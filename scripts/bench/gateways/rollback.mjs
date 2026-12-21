// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

export async function checkRollback(page, enableTestWorkspace, folder, data, doc, source) {
  const button = name => page.getByRole('button', { name, exact: true });
  const head = () => readFile(join(data, 'profiles/current'), 'utf8');
  const original = await head();
  await page.waitForFunction(() => window.__A3_SESSION__ && document.querySelector('.ProseMirror'));
  await page.evaluate(() => {
    const session = window.__A3_SESSION__;
    const shell = document.querySelector('#app[data-v-app], #app > [data-v-app]');
    const store = shell.__vue_app__.config.globalProperties.$pinia._s.get('workspace');
    const state = () => ({
      id: store.workspace?.id, path: store.workspace?.path, active: store.activeId,
      file: store.active?.path, content: store.active?.content,
    });
    function start() {
      let resolve;
      const promise = new Promise(done => { resolve = done; });
      const stop = session.trackWork('test.pending', () => true);
      promise.finally(stop);
      window.a3.finish = resolve;
    }
    // A second native writer bypasses the current WebView's Web Locks.
    async function publish(disableEditor = false) {
      const { hash: baseHash, document } = session.revision;
      const next = JSON.parse(JSON.stringify(document));
      next.revision++;
      next.previousHash = baseHash;
      next.profiles[0].name = 'Concurrent';
      if (disableEditor) next.profiles[0].selection.modules['tano.editor.markdown'] = false;
      const text = JSON.stringify(next);
      const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
      const hash = Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
      const profile = operation => window.__TAURI_INTERNALS__.invoke('host_profile_store', { distroId: next.distroId, operation });
      await profile({ op: 'stage', hash, text });
      if (!await profile({ op: 'publish', hash, baseHash })) throw Error('Concurrent writer lost');
      return hash;
    }
    window.a3 = { state, start, publish, session, store };
    start();
  });
  await page.waitForFunction(() => !window.a3.store.busy && window.a3.state().active && !window.a3.session.busy.value);
  const before = await page.evaluate(() => window.a3.state());
  console.log('opened', before);
  assert.ok(before.id);
  assert.equal(before.path, folder);
  assert.equal(before.file, 'a5.md');
  assert.equal(before.content, source);
  await page.locator('button.manage').click();
  await button('单个模块').click();
  await page.locator('label.module').filter({ hasText: '文件工作区' }).locator('select').selectOption('off');
  const apply = async () => {
    await button('预览并应用').click();
    await button('确认应用').click();
  };
  await apply();
  await page.waitForFunction(() => window.a3.session.error.value.includes('test.pending') && !window.a3.session.busy.value);
  assert.equal(await head(), original);
  assert.deepEqual(await page.evaluate(() => window.a3.state()), before);
  console.log('task blocked local change');
  await page.evaluate(() => {
    const a = window.a3;
    a.finish();
    const stop = a.session.onActivation(async target => {
      if (target.resolved.includes('tano.workspace')) return;
      stop();
      if (a.store.workspace) throw Error('Workspace still open');
      a.winning = await a.publish();
    });
  });
  await apply();
  await enableTestWorkspace();
  await page.waitForFunction(() => !window.a3.session.busy.value && window.a3.session.revision.hash === window.a3.winning);
  const conflicts = await page.evaluate(() => window.a3.session.store.conflicts());
  assert.equal(conflicts.length, 1);
  const candidate = JSON.parse(await readFile(join(data, 'profiles/.revisions', conflicts[0] + '.json'), 'utf8'));
  assert.equal(candidate.profiles[0].selection.modules['tano.workspace'], false);
  assert.deepEqual(await page.evaluate(() => window.a3.state()), before);
  assert.equal(await head(), await page.evaluate(() => window.a3.winning));
  assert.equal(await readFile(doc, 'utf8'), source);
  console.log('restored after CAS loss', conflicts);
  const latest = await page.evaluate(() => {
    window.a3.start();
    return window.a3.publish(true);
  });
  await page.waitForFunction(() => window.a3.session.pendingRefresh.value && !window.a3.session.busy.value);
  assert.equal(await page.evaluate(() => window.a3.session.revision.document.revision), 2);
  await page.evaluate(() => window.a3.finish());
  await page.locator('button.manage').click();
  await button('重新载入档案').click();
  await page.waitForFunction(hash => !window.a3.session.busy.value && window.a3.session.revision.hash === hash, latest);
  assert.equal(await head(), latest);
  assert.equal(await page.evaluate(() => window.a3.session.enabled.includes('tano.editor.markdown')), false);
  assert.equal(await page.evaluate(() => window.a3.state().id), before.id);
  assert.equal(await readFile(doc, 'utf8'), source);
  console.log('deferred remote change applied', latest);
}
