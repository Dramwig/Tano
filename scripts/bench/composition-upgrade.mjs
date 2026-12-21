// SPDX-License-Identifier: Apache-2.0
// Pass two local production builds, the frozen 0.22.1 demo and a dev-channel product.
import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';
import { preview } from 'vite';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';

const [oldDir, newDir] = process.argv.slice(2);
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const sourceHash = sha256(await readFile(resolve(oldDir, 'index.html')));
const channel = new Map([
  // ae15595 rebuilt from the same 0.22.1 source archive as the dev fixture.
  ['6ed145e6dec1a6b156ef77ba261795a64fbb83fda53ae021b2192bf2aeeb7fb1', 'stable'],
  ['f6b385640d9fadb0a5fb921da9c4add544de06bed75445a2a82ac0221aad2163', 'stable'],
  ['513b53b620c54570a9e612fdb71a12ba63bc889e55da24a0970319690c470e2a', 'dev'],
]).get(sourceHash);
assert.ok(channel, 'Expected frozen 0.22.1 browser build');
// ae15595 fixture blob 9ec34260d074125efe4d8c2439690a80c35348bb. Only the
// executionService gate was still present on web in the 0.22.1 source.
const fixture = new URL('../../packages/distro-docs/src/kernel-host/factory/__fixtures__/w35-distro-baseline.json', import.meta.url);
const baseline = (await readFile(fixture, 'utf8')).replaceAll('\r\n', '\n');
assert.equal(sha256(baseline), '0b415577aca52d92ecacb1eeb28ac103a977dcb593c11c536bb1b5fa91cc68c6');
const web = JSON.parse(baseline).manifests.workbench.modules.filter(m => !m.platforms || m.platforms.includes('web'));
assert.equal(web.length, 39);
const expectedSnapshot = scenario => {
  const expected = Object.fromEntries(web.map(m => [m.id, m.enabledByDefault]));
  if (channel === 'stable') expected['tano.execution'] = false;
  if (scenario === 'explicit-off') expected['tano.execution'] = false;
  if (scenario === 'manual') {
    expected['tano.plans'] = expected['tano.assistant'] = expected['tano.templates'] = false;
    expected['tano.editor.markdown'] = true;
  }
  if (scenario === 'disabled') expected['tano.editor.chinese-input'] = false;
  if (scenario === 'domain-change') expected['tano.folder-home'] = false;
  // Explicit mapping of new IDs. No current manifest or migration code as oracle.
  expected['tano.models'] = true;
  for (const id of ['tano.agent-harness', 'tano.session', 'tano.models-extensions']) {
    expected[id] = expected['tano.assistant'];
  }
  assert.equal(Object.keys(expected).length, 43);
  assert.ok(Object.values(expected).every(value => typeof value === 'boolean'));
  return expected;
};
const mismatches = [];
const profiles = [];
console.log({ channel, sourceHash, targetHash: sha256(await readFile(resolve(newDir, 'index.html'))) });
const browser = await chromium.launch();
const servers = [];
const prefs = 'tano.distro.trusted-modules.v1';
const kernel = 'tano.kernel.modules.v1';
async function cancelSwitch(page, scenario, initial) {
  page.setDefaultTimeout(12000);
  const declined=[];
  await page.addLocatorHandler(page.locator('[data-kernel-chrome="approval"] dialog[open]'),async dialog=>{
    const match=(await dialog.innerText()).match(/tano(?:\.[a-z0-9-]+)+/);
    assert.ok(match);
    declined.push(match[0]);
    await dialog.press('Escape');
  },{noWaitAfter:true});
  const storage = () => page.evaluate(() => Object.fromEntries(Object.keys(localStorage)
    .filter(k => k.startsWith('tano.profiles.v1:tano.document-workbench:')).sort()
    .map(k => [k.slice('tano.profiles.v1:tano.document-workbench:'.length), localStorage.getItem(k)])));
  const button = name => page.getByRole('button',{name,exact:true}).first();
  const center = page.locator('.composition-backdrop');
  const manage = async () => {
    await button('组合').click();
    await center.locator('summary').filter({hasText:'切换与管理档案'}).click();
  };
  const confirm = async () => {
    await button('确认应用').click();
    try { await center.waitFor({state:'detached'}); }
    catch (error) {
      console.error('Switch diagnostics',await page.locator('[role=alert],dialog[open]').allInnerTexts(),
        (await center.innerText()).slice(-180));
      throw error;
    }
  };
  const documentOf = state => {
    const raw = state['revision:' + state.current];
    assert.equal(sha256(raw),state.current);
    return JSON.parse(raw);
  };
  const editor = page.locator('.ProseMirror:visible').first();
  const original = sha256(await editor.innerText());
  // Declining an optional seed during activation must leave the old head
  // and document intact, even though a staged archive may exist.
  let rollback=false;
  if (scenario==='session') {
    await manage();
    await center.getByLabel('档案名称').fill('拒绝后恢复');
    await center.getByRole('button',{name:'复制',exact:true}).click();
    await button('确认应用').click();
    await expect(center.locator('[role=alert]')).toContainText('未授权');
    assert.ok(declined.length);
    assert.equal((await storage()).current,initial);
    assert.equal(sha256(await editor.innerText()),original);
    await center.getByRole('button',{name:'关闭',exact:true}).click();
    rollback=true;
  }
  // No grant is supplied. Explicitly switch off the two optional factory
  // seeds in the UI before exercising the affirmative copy/switch path.
  await button('组合').click();
  await button('单个模块').click();
  for (const name of ['文件夹首页','中文输入优化']) {
    await center.locator('label.module').filter({hasText:name+' ·'}).locator('select').selectOption('off');
  }
  await button('预览并应用').click();
  await confirm();
  const prepared=await storage();
  const first=documentOf(prepared);
  assert.equal(first.previousHash,initial);
  assert.equal(first.currentId,'upgrade');
  for (const id of ['tano.folder-home','tano.editor.chinese-input']) {
    assert.equal(first.profiles[0].selection.modules[id],false);
  }
  await manage();
  await center.getByLabel('档案名称').fill('升级复验');
  await center.getByRole('button',{name:'复制',exact:true}).click();
  await confirm();
  const copied = await storage();
  const copy = documentOf(copied);
  assert.equal(copy.previousHash,prepared.current);
  assert.notEqual(copy.currentId,'upgrade');
  assert.deepEqual(copy.profiles[1].upgradeSnapshot,copy.profiles[0].upgradeSnapshot);
  await button('组合').click();
  await button('单个模块').click();
  await center.locator('label.module').filter({hasText:'关系图谱 ·'}).locator('select').selectOption('off');
  await button('预览并应用').click();
  await confirm();
  const before = await storage();
  const edited = documentOf(before);
  assert.equal(edited.previousHash,copied.current);
  assert.equal(edited.currentId,copy.currentId);
  assert.equal(edited.profiles[1].selection.modules['tano.graph'],false);
  assert.equal(edited.profiles[0].upgradeSnapshot['tano.graph'],true);
  await manage();
  await button('由升级保留').click();
  await button('取消').click();
  await expect(button('由升级保留')).toBeEnabled();
  await expect(button('升级复验')).toBeDisabled();
  const cancelledState=await storage();
  assert.deepEqual(cancelledState,before);
  await page.reload();
  await editor.waitFor();
  const reopenedState=await storage();
  assert.deepEqual(reopenedState,before);
  assert.equal(sha256(await editor.innerText()),original);
  await manage();
  await expect(button('升级复验')).toBeDisabled();
  await button('由升级保留').click();
  await confirm();
  const after = await storage();
  const switched = documentOf(after);
  assert.equal(switched.previousHash,before.current);
  assert.equal(switched.currentId,'upgrade');
  assert.deepEqual(switched.profiles,edited.profiles);
  assert.equal(sha256(await editor.innerText()),original);
  console.log(JSON.stringify({channel,scenario,initial,declined,rollback,prepared:prepared.current,copy:copied.current,
    edited:before.current,cancelled:true,reloaded:true,switched:after.current,
    states:[before,cancelledState,reopenedState].map(state=>sha256(JSON.stringify(state))),
    revisions:[copy.revision,edited.revision,switched.revision],original}));
}
try {
  for (const dir of [oldDir, newDir]) servers.push(await preview({
    root: resolve('apps/client'), build: { outDir: resolve(dir) },
    preview: { host: '127.0.0.1', port: 43912 + servers.length, strictPort: true },
  }));
  const scenarios = ['session', 'empty', 'manual', 'disabled', 'domain-change'];
  if (channel === 'dev') scenarios.push('explicit-off', 'explicit-on');
  for (const scenario of scenarios) {
    const source = await browser.newPage({ locale: 'zh-CN' });
    await source.addInitScript(({ prefs, kernel, scenario }) => {
      if (scenario.startsWith('explicit-')) localStorage.setItem(prefs,
        JSON.stringify({ 'tano.execution': scenario === 'explicit-on' }));
      if (scenario === 'manual') localStorage.setItem(prefs, JSON.stringify({
        'tano.plans': false, 'tano.assistant': false, 'tano.templates': false, 'tano.editor.markdown': true,
      }));
      if (scenario === 'empty') localStorage.setItem(prefs, '{}');
      if (scenario === 'domain-change') localStorage.setItem(prefs, JSON.stringify({ 'tano.folder-home': false }));
      if (scenario === 'disabled') localStorage.setItem(kernel, JSON.stringify({
        'tano.editor.chinese-input': [], $factoryDefaults: [], $disabledSeeds: ['tano.editor.chinese-input'],
      }));
    }, { prefs, kernel, scenario });
    await source.goto(servers[0].resolvedUrls.local[0]);
    await source.locator('.ProseMirror').first().waitFor();
    await source.waitForFunction(() => localStorage.getItem('tano.demo.markdown.zh-cn.v1') &&
      !JSON.parse(localStorage.getItem('tano.kernel.boot.v1') ?? '[]').length);
    const state = await source.context().storageState();
    await source.context().close();
    const url = servers[1].resolvedUrls.local[0];
    state.origins[0].origin = new URL(url).origin;
    const page = await browser.newPage({ locale: 'zh-CN', storageState: state });
    await page.goto(url);
    if (!scenario.startsWith('explicit-')) {
      const review = page.locator('[data-upgrade-review="execution"]');
      await review.waitFor({ timeout: 16000 });
      const defaultButton = review.locator('[data-execution-choice="false"]');
      assert.ok(await defaultButton.evaluate(node => node === document.activeElement));
      await review.locator('[data-execution-choice="true"]').evaluate(node => node.click());
      assert.equal(await page.evaluate(() => localStorage.getItem('tano.profiles.v1:tano.document-workbench:current')), null);
      if (scenario === 'empty') {
        await page.reload();
        await review.waitFor();
      }
      await review.locator(`[data-execution-choice="${channel === 'dev'}"]`).click();
    }
    await page.locator('.ProseMirror').first().waitFor({ timeout: 16000 });
    const migrated = await page.evaluate(({ prefs, kernel }) => {
      const prefix = 'tano.profiles.v1:tano.document-workbench:';
      const current = localStorage.getItem(prefix + 'current');
      const text = localStorage.getItem(prefix + 'revision:' + current);
      const profile = JSON.parse(text).profiles[0];
      return { current, text, snapshot: profile.upgradeSnapshot, prefs: localStorage.getItem(prefs), kernel: localStorage.getItem(kernel),
        wizard: !!document.querySelector('.composition-backdrop') };
    }, { prefs, kernel });
    assert.equal(migrated.wizard, false);
    assert.equal(sha256(migrated.text), migrated.current);
    profiles.push({ scenario, digest: migrated.current, text: migrated.text });
    const expected = expectedSnapshot(scenario);
    for (const id of new Set([...Object.keys(expected), ...Object.keys(migrated.snapshot)])) {
      if (expected[id] !== migrated.snapshot[id]) {
        mismatches.push({ scenario, id, expected: expected[id], actual: migrated.snapshot[id] });
      }
    }
    assert.equal(migrated.prefs, state.origins[0].localStorage.find(item => item.name === prefs)?.value ?? null);
    if (scenario === 'disabled') assert.ok(JSON.parse(migrated.kernel).$disabledSeeds.includes('tano.editor.chinese-input'));
    console.log(scenario, JSON.stringify(migrated.snapshot));
    if (process.argv.includes('--cancel-switch')) await cancelSwitch(page,scenario,migrated.current);
    await page.context().close();
  }
  assert.deepEqual(mismatches, []);
  const output = process.argv.find(arg => arg.startsWith('--profiles='));
  if (output) {
    // Disposable Chromium contexts only. Never export the rest of the session.
    await writeFile(output.slice('--profiles='.length), JSON.stringify({
      channel, sourceHash, targetHash: sha256(await readFile(resolve(newDir, 'index.html'))), profiles,
    }, null, 2) + '\n', { flag: 'wx' });
  }
} finally {
  await browser.close();
  await Promise.all(servers.map(server => server.close()));
}
