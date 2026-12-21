// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import assert from 'node:assert/strict';

const suites = ['writing', 'knowledge', 'personal', 'agent', 'developer', 'model-gateway'];

// A fresh device profile fixture has no workspaces, approvals, grants, sessions
// or kernel history. Factory sandbox activation is confirmed in the real UI.
export async function seedDeviceProfile(appData, mask, modules = {}) {
  assert.match(basename(appData), /^app\.tano\.cold-start-bench\.c6(?:-[a-z0-9-]+)?$/);
  assert.ok(Number.isInteger(mask) && mask >= 0 && mask < 64);
  const distroId = 'tano.document-workbench';
  const currentId = 'cold-start';
  const selection = {
    version: 1, distroId, suites: suites.filter((_, i) => mask & (1 << i)).map(name => 'tano.suite.' + name),
    // The native mirror is byte-compared against a BTreeMap, including key order.
    modules: Object.fromEntries(Object.keys(modules).sort().map(id => [id, modules[id]])),
  };
  const profile = { id: currentId, name: '冷启动验证', selection };
  const body = JSON.stringify({ version: 1, distroId, revision: 1, previousHash: null, currentId, profiles: [profile] });
  const hash = createHash('sha256').update(body).digest('hex');
  const dir = join(appData, 'profiles');
  await mkdir(appData);
  await mkdir(dir);
  await mkdir(join(dir, currentId));
  await mkdir(join(dir, '.revisions'));
  await writeFile(join(dir, currentId, 'composition.json'), JSON.stringify(profile), { flag: 'wx' });
  await writeFile(join(dir, '.revisions', hash + '.json'), body, { flag: 'wx' });
  await writeFile(join(dir, 'current'), hash, { flag: 'wx' });
}

export async function inspectDesktop(page, mask) {
  const required = ['tano.plugins', 'tano.models', 'tano.updates'];
  if (mask & 19) required.push('tano.workspace');
  if (mask & 3) required.push('tano.editor.markdown');
  if (mask & 1) required.push('tano.editor.chinese-input', 'tano.suggestions');
  if (mask & 2) required.push('tano.objects', 'tano.folder-home');
  if (mask & 4) required.push('tano.mail', 'tano.mail-rules', 'tano.plans');
  if (mask & 8) required.push('tano.assistant', 'tano.session', 'tano.agent-harness', 'tano.models-extensions', 'tano.agent-gateway', 'agent.chat');
  if (mask & 16) required.push('tano.git', 'tano.ssh', 'tano.execution');
  if (mask & 32) required.push('tano.model-gateway', 'tano.model-gateway-panel');
  const deadline = Date.now() + 24000;
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const approve = page.getByRole('button', { name: /^(批准|Approve)$/ });
  let state;
  try {
    // CDP may attach to WebView2's initial about:blank document. Wait for
    // the application's own root before polling the live registry.
    await page.locator('#app').waitFor({ state: 'attached', timeout: 12000 });
    while (Date.now() < deadline) {
      if (await approve.isVisible()) await approve.click({ timeout: 4000 });
      state = await page.evaluate(ids => {
        const list = window.__TANO_FACTORY_MODULES__?.list() ?? [];
        const active = list.filter(entry => entry.active).map(entry => entry.id);
        return {
          active, missing: ids.filter(id => !active.includes(id)),
          failures: list.filter(entry => ['failed', 'waiting'].includes(entry.state)).map(entry => [entry.id, entry.state, entry.lastError]),
          workspace: !!document.querySelector('#app[data-v-app], #app > [data-v-app]')?.__vue_app__?.config.globalProperties.$pinia?._s.get('workspace')?.workspace,
          editor: !!document.querySelector('.ProseMirror,.cm-content'),
          blank: !!document.querySelector('.composition-home'),
          root: !!document.querySelector('.app-shell'),
          panel: !!document.querySelector('[data-sandbox-tab-anchor*=gateway] iframe'),
          notice: document.querySelector('[data-kernel-chrome=notice]')?.textContent,
        };
      }, required);
      if (!state.missing.length && (mask ? state.root : state.blank) && (!(mask & 19) || state.workspace)
          && (!(mask & 3) || state.editor) && (mask !== 32 || state.panel)) break;
      await page.waitForTimeout(130);
    }
    assert.deepEqual(state.missing, []);
    assert.deepEqual(state.failures, []);
    assert.deepEqual(errors, []);
    assert.equal(state.workspace, !!(mask & 19));
    if (mask & 3) assert.ok(state.editor);
    if (mask === 2) {
      await page.evaluate(async () => {
        const shell = document.querySelector('#app[data-v-app], #app > [data-v-app]');
        const store = shell.__vue_app__.config.globalProperties.$pinia._s.get('workspace');
        await store.openDirectory('', { newTab: true });
      });
      const view = page.locator('.folder-view').first();
      await view.locator('[data-path]').first().waitFor({ timeout: 8000 });
      state.layout = await view.locator('[data-column]').evaluateAll(nodes => nodes.map(node => node.dataset.column));
      assert.deepEqual(state.layout, ['name', 'modified', 'type', 'size']);
      assert.equal(await view.locator('[data-path^=".tano"]').count(), 0);
      assert.deepEqual(errors, []);
    }
    if (mask === 32) {
      assert.ok(state.panel);
      const frame = page.frameLocator('[data-sandbox-tab-anchor*=gateway] iframe').frameLocator('iframe');
      const timeout = 5000;
      await frame.locator('#refresh').click({ timeout });
      await frame.locator('#status').filter({ hasText: '尚未配置连接' }).waitFor({ timeout });
      await page.locator('button.launcher').filter({ hasText: '管理模型网关' }).click({ timeout });
      const dialog = page.locator('dialog[open]').filter({ hasText: '本机模型网关' });
      await dialog.locator('fieldset:enabled').waitFor({ timeout });
      assert.match(await dialog.innerText(), /监听已关闭/);
      assert.equal(await dialog.locator('[role=alert]').count(), 0);
      assert.ok(await dialog.getByRole('button', { name: '授权并启动监听' }).isDisabled({ timeout }));
      await dialog.locator('summary').filter({ hasText: '签发本机客户端密钥' }).click({ timeout });
      assert.ok(await dialog.getByRole('button', { name: '确认签发' }).isDisabled({ timeout }));
      await dialog.locator('header button').click({ timeout });
      await dialog.waitFor({ state: 'hidden', timeout });
      assert.deepEqual(errors, []);
      state.gateway = { panel:'unconfigured', listening:false, clientIssuanceDisabled:true, managementClosed:true };
    }
    if (!mask) assert.deepEqual(state.active.slice().sort(), required.sort());
    assert.ok(mask ? state.root : state.blank);
    return { mask, ...state };
  } catch (error) {
    const body = await page.locator('body').innerText().catch(() => '');
    throw new Error(JSON.stringify({ mask, state, errors, last: body.slice(-440), error: String(error) }));
  }
}

export async function inspectHints(page, workspace) {
  const results = [];
  const timeout = 7000;
  const rule = join(workspace, '.tano', 'rules', 'recommended-modules.json');
  const updateRule = async reason => {
    await writeFile(rule, JSON.stringify({ modules: ['tano.plans', 'workspace.untrusted'], reason }));
    const present = await page.evaluate(async () => {
      const shell = document.querySelector('#app[data-v-app], #app > [data-v-app]');
      const store = shell.__vue_app__.config.globalProperties.$pinia._s.get('workspace');
      await store.refresh();
      return store.workspace.files.some(f => f.path === '.tano/rules/recommended-modules.json');
    });
    assert.equal(present, true);
  };
  await mkdir(join(workspace, '.tano', 'rules'), { recursive: true });
  await updateRule('Recommendation A');
  const suggestion = page.locator('[data-discovery="recommendation"]');
  await suggestion.filter({ hasText: 'Recommendation A' }).waitFor({ timeout });
  const plansActive = () => page.evaluate(() => window.__TANO_FACTORY_MODULES__.list().some(m => m.id === 'tano.plans' && m.active));
  assert.equal(await plansActive(), false);
  await suggestion.getByRole('button', { name: '忽略此版本' }).click({ timeout });
  await suggestion.waitFor({ state: 'detached', timeout });
  await updateRule('Recommendation A');
  await page.waitForTimeout(1600);
  assert.equal(await suggestion.count(), 0);
  await updateRule('Recommendation B updated');
  await suggestion.filter({ hasText: 'Recommendation B updated' }).waitFor({ timeout });
  assert.match(await suggestion.innerText(), /本机不可用或需单独检查工作区信任：workspace.untrusted/);
  await suggestion.getByRole('button', { name: '预览可用模块' }).click({ timeout });
  const preview = page.getByRole('dialog', { name: '确认组合变更' });
  await preview.waitFor({ timeout });
  assert.match(await preview.innerText(), /tano.plans/);
  assert.doesNotMatch(await preview.innerText(), /workspace.untrusted/);
  await preview.getByRole('button', { name: '取消' }).click({ timeout });
  await suggestion.waitFor({ state: 'detached', timeout });
  assert.equal(await plansActive(), false);
  results.push({ recommendation: 'changed', ignoredSame: true, excludedUnknown: true, active: false });
  const notice = page.locator('[data-discovery="resource"]');
  for (const [file, id] of [['sample.eml', 'tano.mail'], ['sample.table.json', 'tano.data-tables']]) {
    const active = () => page.evaluate(id => window.__TANO_FACTORY_MODULES__.list().some(m => m.id === id && m.active), id);
    assert.equal(await active(), false);
    const entry = await page.evaluate(file => {
      const shell = document.querySelector('#app[data-v-app], #app > [data-v-app]');
      return shell.__vue_app__.config.globalProperties.$pinia._s.get('workspace').workspace.files.find(f => f.path === file)?.id;
    }, file);
    assert.ok(entry, file);
    await page.locator('.tree-row[data-entry-id="' + entry + '"]').first().click({ timeout });
    const button = notice.getByRole('button').filter({ hasText: id });
    await button.waitFor({ timeout });
    assert.equal(await active(), false);
    await button.evaluate(node => node.click());
    assert.equal(await page.locator('dialog[open]').count(), 0);
    await button.click({ timeout });
    const dialog = page.getByRole('dialog', { name: '确认组合变更' });
    await dialog.waitFor({ timeout });
    assert.ok((await dialog.innerText()).includes('处理资源 · ' + id));
    await dialog.getByRole('button', { name: '取消' }).click({ timeout });
    await notice.waitFor({ state: 'detached', timeout });
    assert.equal(await active(), false);
    results.push({ file, id, preview: true, cancelled: true, active: false });
  }
  return results;
}

export async function inspectWithdrawal(page, mask, workspace, appData) {
  assert.equal(mask, 63);
  const hash = bytes => createHash('sha256').update(bytes).digest('hex');
  const files = async () => Object.fromEntries(await Promise.all(
    ['README.md','notes.md','tasks.md','.tano/config.json'].map(async path =>
      [path, hash(await readFile(join(workspace, path)))])));
  const before = await files();
  const profiles = join(appData, 'profiles');
  let previous = null;
  async function inspectRevision(revision) {
    const current = await readFile(join(profiles,'current'), 'utf8');
    assert.match(current, /^[a-f0-9]{64}$/);
    const bytes = await readFile(join(profiles,'.revisions',current + '.json'));
    assert.equal(hash(bytes), current);
    const doc = JSON.parse(bytes.toString('utf8'));
    assert.equal(doc.revision, revision);
    assert.equal(doc.previousHash, previous);
    previous = current;
    return doc.profiles[0].selection;
  }
  let revision = 1;
  const initial = await inspectRevision(revision);
  const plugins = () => page.evaluate(() => {
    const shell = document.querySelector('#app[data-v-app], #app > [data-v-app]');
    const store = shell.__vue_app__.config.globalProperties.$pinia._s.get('workspace');
    return store.installedPlugins.map(({ manifest, enabled, rule }) => {
      const { id, name } = manifest;
      const live = store.pluginRuntime.find(item => item.id === id);
      const exposed = ['pluginViews','pluginCommands','pluginFileHandlers','pluginSlashCommands',
        'pluginCodeBlockRenderers','pluginStatusBarItems','pluginSettingsPages']
        .filter(key => store[key].some(item => (item.pluginId ?? item.view?.pluginId) === id));
      if (manifest.appearance) exposed.push('appearance:' + rule.integrity);
      if (live?.assistantTools?.length) exposed.push('assistantTools');
      if (live?.assistantContextProviders?.length) exposed.push('assistantContextProviders');
      if (live?.views?.some(view => view.hasUiTreeProvider)) exposed.push('uiTreeProviders');
      return { id, name, enabled, status: live?.status, instanceId: live?.instanceId, exposed, plugin: true };
    });
  });
  const list = () => page.evaluate(() => window.__TANO_FACTORY_MODULES__.list());
  const points = entry => page.evaluate(({ id, groupId }) =>
    [groupId ?? id, 'sandbox-workbench-commands:' + id, 'sandbox-workbench-views:' + id]
      .flatMap(key => window.__TANO_FACTORY_MODULES__.points(key)), entry);
  const click = name => page.getByRole('button', { name, exact: true }).click({ timeout: 7000 });
  const results = [];
  const errors = [];
  page.on('pageerror', error => errors.push(error.name));
  const all = await list();
  const bundled = await plugins();
  assert.equal(bundled.length, 17);
  const entries = all.filter(m => (m.active || m.deferred) && !['tano.plugins','tano.updates'].includes(m.id));
  assert.equal(entries.length, 27);
  const catalog = all.find(m => m.id === 'tano.models-provider');
  assert.ok(catalog && !catalog.active && !catalog.deferred);
  entries.sort((a,b) => Number(a.id === 'tano.workspace') - Number(b.id === 'tano.workspace'));
  const appearance = await Promise.all(['theme-paper','theme-tide','theme-contrast','theme-layouts',
    'material-icon-theme','vscode-icons'].map(async id => ({
    id, name: JSON.parse(await readFile(join('packages/distro-docs/src/plugins', id, 'manifest.json'), 'utf8')).name,
    plugin: true, appearance: true, exposed: [],
  })));
  entries.unshift(catalog, ...appearance, ...bundled);
  for (const entry of entries) {
    let registered = entry.plugin ? entry.exposed : await points(entry);
    let oldInstance;
    if (entry.plugin && !entry.appearance) {
      const old = (await plugins()).find(item => item.id === entry.id);
      assert.ok(old.enabled && old.instanceId);
      oldInstance = old.instanceId;
    }
    console.error('Stopping', entry.id);
    const manual = entry === catalog || entry.appearance;
    for (const choice of manual ? ['on','off','on','follow'] : ['off','follow']) {
      const enabled = choice === 'follow' ? !manual : choice === 'on';
      await click('组合');
      await click('单个模块');
      const select = page.locator('label.module').filter({ hasText: entry.name + ' ·' }).locator('select');
      await select.selectOption(choice, { timeout: 7000 });
      await click('预览并应用');
      await click('确认应用');
      const end = Date.now() + 18000;
      while (await page.locator('.composition-backdrop').count()) {
        if (Date.now() > end) throw new Error(entry.id + ' ' + enabled + ' failed ' +
          (await page.locator('body').innerText()).slice(-380) + JSON.stringify(errors));
        if (enabled && await page.getByRole('button', { name: '批准', exact: true }).isVisible()) await click('批准');
        await page.waitForTimeout(90);
      }
      const status = await list();
      if (entry.appearance) {
        const current = (await plugins()).find(item => item.id === entry.id);
        assert.equal(!!current?.enabled, enabled, entry.id);
        if (enabled && !registered.length) {
          registered = current.exposed;
          assert.match(registered[0], /^appearance:.{32,}/);
        }
        assert.deepEqual(current?.exposed ?? [], enabled ? registered : [], entry.id);
      } else if (entry.plugin) {
        const end = Date.now() + 7000;
        let current;
        do {
          current = (await plugins()).find(item => item.id === entry.id);
          if (!enabled ? !current?.enabled && !current?.instanceId :
            current?.enabled && ['running','idle'].includes(current.status) &&
            JSON.stringify(current.exposed) === JSON.stringify(registered)) break;
          await page.waitForTimeout(100);
        } while (Date.now() < end);
        assert.equal(!!current?.enabled, enabled, entry.id);
        assert.deepEqual(current?.exposed ?? [], enabled ? registered : [], entry.id);
        if (enabled) {
          assert.ok(current.instanceId && ['running','idle'].includes(current.status), JSON.stringify(current));
          assert.notEqual(current.instanceId, oldInstance);
        } else assert.ok(!current?.instanceId, JSON.stringify(current));
      } else {
        const current = status.find(m => m.id === entry.id);
        assert.equal(Boolean(current.active || current.deferred), enabled, entry.id);
        assert.ok(!['failed','waiting'].includes(current.state), entry.id);
        if (manual && revision === 1) registered = await points(entry);
        assert.deepEqual(await points(entry), enabled ? registered : [], entry.id);
      }
      assert.deepEqual(await files(), before);
      assert.deepEqual(await inspectRevision(++revision), choice === 'follow' ? initial : {
        ...initial, modules: { ...initial.modules, [entry.id]: enabled },
      });
      if (enabled) assert.deepEqual(status.filter(m => ['failed','waiting'].includes(m.state)).map(m => m.id), []);
    }
    results.push({ id: entry.id, registered, withdrawn: true, restored: true, ...(oldInstance && { replacedInstance: true }) });
  }
  const leases = await page.evaluate(() => window.__releaseResults);
  const expected = ['plans','mail','models','agent-harness','model-gateway','models-extensions',
    'agent-gateway','ssh','execution','git','import','workspace'].map(name => 'tano.' + name);
  assert.deepEqual([...new Set(leases.map(([id]) => id))].sort(), expected.sort());
  assert.deepEqual(leases.filter(([, result]) => result !== 'absent'), []);
  assert.deepEqual(errors, []);
  return { results, leases, unchangedFiles: before, revision, head: previous };
}
