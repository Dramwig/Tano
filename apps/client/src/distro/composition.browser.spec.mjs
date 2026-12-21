// SPDX-License-Identifier: Apache-2.0
import { expect, test } from '@playwright/test';
import { createServer } from 'vite';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';

let server;
test.use({ locale: 'zh-CN' });
test.beforeAll(async () => {
  server = await createServer({
    root: fileURLToPath(new URL('../../', import.meta.url)),
    server: { host: '127.0.0.1', port: 43897, watch: null, hmr: false },
  });
  await server.listen();
});
test.afterAll(async () => { await server?.close(); });

const button = (page, name) => page.getByRole('button', { name, exact: true });
for (const locale of ['en-US', 'es-ES', 'de-DE', 'ja-JP', 'zh-TW']) {
  test('first-run suites and trusted approval in ' + locale, async ({ page }) => {
    test.setTimeout(60000);
    const path = new URL('../../../../packages/workbench/src/i18n/locales/' + locale + '.json', import.meta.url);
    const messages = JSON.parse(await readFile(path, 'utf8'));
    await page.addInitScript(tag => localStorage.setItem('tano.preference.locale', tag), locale);
    await page.goto(server.resolvedUrls.local[0]);
    const center = page.locator('.composition-backdrop');
    await expect(center).toBeVisible({ timeout: 45000 });
    await expect(page.locator('html')).toHaveAttribute('lang', locale);
    for (const key of ['选择你的工作台', '写作', '知识库', '开发者', '个人事务', 'Agent 工作台']) {
      await expect(center).toContainText(messages[key]);
    }
    await button(page, messages['跳过']).click();
    await button(page, messages['确认应用']).click();
    await expect(button(page, messages['交给 Agent'])).toBeVisible();
  });
}

async function apply(page, mask) {
  const cards = page.locator('.cards button');
  await expect(cards).toHaveCount(5, { timeout: 60000 });
  for (let i = 0; i < 5; i++) if (mask & (1 << i)) await cards.nth(i).click();
  await button(page, mask ? '预览并应用' : '跳过').click();
  await button(page, '确认应用').click();
  // Only the application’s bundled kernel seeds can request approval in this empty browser context.
  await expect.poll(async () => {
    const approve = button(page, '批准');
    if (await approve.isVisible()) await approve.click();
    return await page.locator('.composition-backdrop [role=alert]').first().textContent({ timeout: 50 })
      .catch(() => page.locator('.composition-backdrop').count());
  }, { timeout: 30000, intervals: [100, 200] }).toBe(0);
}

async function verify(page, mask, conflicting = false) {
  const workspace = Boolean(mask & 19);
  const active = ['tano.plugins', 'tano.models'];
  if (workspace) active.push('tano.workspace');
  if (mask & 3) active.push('tano.editor.markdown');
  if (mask & 1) active.push('tano.editor.chinese-input', 'tano.suggestions');
  if (mask & 2) active.push('tano.objects', 'tano.folder-home');
  if (mask & 4) active.push('tano.plans');
  if (mask & 8) active.push('tano.assistant', 'tano.session', 'tano.agent-harness', 'tano.models-extensions', 'agent.chat');
  await expect.poll(() => page.evaluate(ids => {
    const list = window.__TANO_FACTORY_MODULES__?.list();
    const missing = ids.filter(id => !list?.some(entry => entry.id === id && entry.active));
    return missing.length ? { missing, notice: document.querySelector('[data-kernel-chrome=notice]')?.textContent,
      content: document.body.innerText.slice(-260), guard: localStorage.getItem('tano.kernel.boot.v1') } : [];
  }, active), { timeout: 25000 }).toEqual([]);
  const root = !mask ? '.composition-home' : mask & 3 ? '.ProseMirror' : '.app-shell';
  if (conflicting && mask & 3) {
    const merge = page.getByRole('region', { name: '冲突合并视图' });
    await expect(merge).toBeVisible({ timeout: 20000 });
    await expect(merge).toContainText('# draft');
    await expect(merge).toContainText('# outside');
  } else await expect(page.locator(root).first()).toBeVisible({ timeout: 20000 });
  if (mask && !(mask & 3)) {
    const home = workspace ? '文件' : mask === 12 ? /今天|打开助手/ : mask & 4 ? /日历|今天|年/ : '打开助手';
    await expect(page.locator('.app-shell').first()).toContainText(home);
  }
  await waitForWorkerGuards(page);
  await expect(page.locator('[data-kernel-chrome=notice]')).toHaveCount(0);
  const result = await page.evaluate(() => {
    const entries = window.__TANO_FACTORY_MODULES__.list();
    return {
      failures: entries.filter(entry => ['failed', 'waiting'].includes(entry.state)).map(entry => entry.id),
      active: entries.filter(entry => entry.active).map(entry => entry.id),
      files: Object.keys(localStorage).filter(key => key.startsWith('tano.demo.markdown.')),
    };
  });
  expect(result.failures).toEqual([]);
  expect(result.active.includes('tano.workspace')).toBe(workspace);
  expect(result.active.includes('tano.assistant')).toBe(Boolean(mask & 8));
  expect(result.active.includes('tano.plans')).toBe(Boolean(mask & 4));
  if (!workspace) {
    expect(result.files).toEqual([]);
    await expect(page.locator('.ProseMirror')).toHaveCount(0);
  }
  if (!mask) expect(result.active.sort()).toEqual(['tano.models', 'tano.plugins']);
  await expect(page.locator('.composition-backdrop')).toHaveCount(0);
}

async function waitForWorkerGuards(page) {
  // Reloading with a worker inside its boot guard deliberately triggers safe mode.
  // Require the guards to settle first. The interrupted-boot case is tested separately.
  let clearSince;
  await expect.poll(async () => {
    const pending = await page.evaluate(() => JSON.parse(localStorage.getItem('tano.kernel.boot.v1') ?? '[]'));
    if (pending.length) clearSince = undefined;
    else clearSince ??= Date.now();
    return clearSince && Date.now() - clearSince >= 600;
  }, { timeout: 20000, intervals: [100] }).toBe(true);
}

async function verifyDemoData(page, mask) {
  const outcome = await page.evaluate(async () => {
    const load = suffix => {
      const url = performance.getEntriesByType('resource').find(item => item.name.endsWith(suffix))?.name;
      if (!url) throw new Error('Missing module ' + suffix);
      return import(url);
    };
    const { useWorkspaceStore } = await load('/workspace/src/stores/workspace.ts');
    const { useWorkbenchRuntime } = await load('/workbench/src/runtime.ts');
    const { adapter } = useWorkbenchRuntime();
    if (adapter.mode !== 'demo') throw new Error('Requires an isolated browser demo');
    const store = useWorkspaceStore();
    const key = 'tano.demo.markdown.zh-cn.v1';
    const path = 'data-probe.md';
    const files = () => JSON.parse(localStorage.getItem(key)).files;
    const base = '# start\n\nshared\n\nend\n';
    const objects = Object.entries(files()).filter(([key]) => key.startsWith('.tano/objects/'));
    if (objects.length < 2 || !Object.keys(files()).some(key => key.endsWith('.png'))) {
      throw new Error('Missing object or attachment fixtures');
    }
    const [source, target] = objects.slice(0, 2).map(([, file]) => {
      const { id, type } = JSON.parse(file.content);
      return { id, type };
    });
    await adapter.create('.tano/relations.tano-relations.json', JSON.stringify({
      version: 1, relations: [{ id: 'a71fff', type: 'related', source, target }],
    }));
    await adapter.create('.tano/rules/assistant.md', 'Local test fixture only.\n');
    const before = files();
    await adapter.create('original.md', base);
    const id = files()['original.md'].id;
    await adapter.rename('original.md', path);
    await store.refresh();
    const file = store.workspace.files.find(entry => entry.path === path);
    await store.openFile(file, { rawSource: true });
    store.setAutoSave(false);
    const external = content => {
      const data = JSON.parse(localStorage.getItem(key));
      data.files[path].content = content;
      data.files[path].modified++;
      localStorage.setItem(key, JSON.stringify(data));
    };
    const original = await adapter.read(path);
    store.editDocument(id, base.replace('start', 'local'));
    external(base.replace('end', 'remote'));
    const stale = await adapter.write(path, 'unexpected write', original.hash);
    if (stale.status !== 'conflict' || stale.snapshot.content !== base.replace('end', 'remote')) {
      throw new Error('Stale write must return the current external content');
    }
    if (!await store.flush()) throw new Error('Independent edits failed');
    const merged = files()[path].content;
    store.editDocument(id, merged.replace('local', 'draft'));
    external(merged.replace('local', 'outside'));
    const flushed = await store.flush();
    const doc = store.documents.find(d => d.id === id);
    const after = files();
    for (const [name, entry] of Object.entries(before)) {
      if (entry.id !== after[name]?.id || entry.content !== after[name]?.content) {
        throw new Error('Unrelated demo file changed: ' + name);
      }
    }
    return { id, before, copyPath: doc.conflict?.copyPath, sameId: Boolean(id) && id === file.id && id === after[path].id && !after['original.md'],
      flushed, merged, remote: after[path].content, draft: doc.content, copy: after[doc.conflict?.copyPath]?.content };
  });
  const merged = '# local\n\nshared\n\nremote\n';
  const draft = merged.replace('local', 'draft');
  const { id, copyPath, before, ...result } = outcome;
  expect(id).toMatch(/^[0-9a-f]{6}$/);
  const remote = merged.replace('local', 'outside');
  expect(result).toEqual({ sameId: true, flushed: true, merged, draft, copy: draft, remote });
  return async () => {
    const restored = await page.evaluate(({ copy, before, assistant }) => {
      const { files } = JSON.parse(localStorage.getItem('tano.demo.markdown.zh-cn.v1'));
      const names = Object.keys(files).filter(name => !['data-probe.md', copy].includes(name)).sort();
      for (const name of Object.keys(before)) {
        if (before[name].id !== files[name]?.id || before[name].content !== files[name]?.content) {
          throw new Error('Unrelated file changed after reload: ' + name);
        }
      }
      // ensureAgentIdentities can finish after the initial snapshot. Accept
      // exactly the browser transport's single portable person record.
      const extra = names.filter(name => !Object.hasOwn(before, name));
      const agents = names.filter(name => name.startsWith('.tano/objects/') &&
        JSON.parse(files[name].content).properties?.memberKind === 'agent' &&
        JSON.parse(files[name].content).name === '浏览器模拟');
      if (extra.length && (!assistant || extra.length !== 1 || agents.length !== 1 || agents[0] !== extra[0])) {
        throw new Error('Unexpected files after reload: ' + extra.join(', '));
      }
      const file = files['data-probe.md'];
      return { id: file.id, remote: file.content, draft: files[copy]?.content,
        added: extra.map(name => [name, JSON.parse(files[name].content)]),
        copies: Object.keys(files).filter(name => name.startsWith('data-probe.conflict-')) };
    }, { copy: copyPath, before, assistant: Boolean(mask & 8) });
    const { added, ...saved } = restored;
    for (const [name, agent] of added) {
      expect(agent.id).toMatch(/^[0-9a-f]{6}$/);
      expect(name).toBe(`.tano/objects/${agent.id}.tano.json`);
      expect(agent).toEqual({ version: 1, id: agent.id, type: 'person', name: '浏览器模拟',
        description: '', archived: false, properties: { memberKind: 'agent' } });
    }
    expect(saved).toEqual({ id, remote, draft, copies: [copyPath] });
  };
}

for (let mask = 0; mask < 32; mask++) {
  test('web composition ' + mask.toString(2).padStart(5, '0') + ' activates and survives restart', async ({ page }) => {
    test.setTimeout(120000);
    const errors = [];
    await page.addInitScript(() => performance.setResourceTimingBufferSize(6000));
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(server.resolvedUrls.local[0]);
    await apply(page, mask);
    await verify(page, mask);
    const verifyReopened = mask & 19 ? await verifyDemoData(page, mask) : undefined;
    // Opening the probe and refreshing the directory can activate deferred Workers.
    if (verifyReopened) await waitForWorkerGuards(page);
    await page.reload();
    await verify(page, mask, Boolean(verifyReopened));
    await verifyReopened?.();
    await button(page, '种子工作台与恢复').click();
    const shell = page.locator('.seed-page');
    await expect(shell.locator('output')).toContainText('模型未授权', { timeout: 18000 });
    await expect(shell.locator('#recover')).toBeEnabled();
    await expect(shell.locator('#reset')).toBeEnabled();
    expect(JSON.parse(await shell.locator('pre').textContent()).modules).toHaveLength(5);
    await button(page, '返回工作台').click();
    await expect(page.locator('[data-seed-recovery]')).toBeVisible();
    expect(errors).toEqual([]);
  });
}

test('manual provider shutdown suspends dependants until follow-suite is restored', async ({ page }) => {
  test.setTimeout(90000);
  await page.addInitScript(() => performance.setResourceTimingBufferSize(6000));
  await page.goto(server.resolvedUrls.local[0]);
  await apply(page, 2);
  await verify(page, 2);
  const toggle = async (entry, value) => {
    await button(page, entry).click();
    await button(page, '单个模块').click();
    await page.locator('label.module').filter({ hasText: '文件工作区' }).locator('select').selectOption(value);
    await button(page, '预览并应用').click();
    await button(page, '确认应用').click();
    await expect(page.locator('.composition-backdrop')).toHaveCount(0);
  };
  await toggle('组合', 'off');
  await expect(page.locator('.composition-home')).toBeVisible();
  expect(await page.evaluate(() => window.__TANO_FACTORY_MODULES__.list()
    .filter(item => item.state === 'waiting').map(item => item.id))).toEqual(expect.arrayContaining([
    'tano.editor.markdown', 'tano.graph', 'tano.attachments', 'tano.objects', 'tano.import',
  ]));
  await toggle('选择套件与模块', 'follow');
  await verify(page, 2);
});

test('a pending worker guard survives a profile restart and prevents sandbox restoration', async ({ page }) => {
  test.setTimeout(90000);
  await page.addInitScript(() => performance.setResourceTimingBufferSize(6000));
  await page.goto(server.resolvedUrls.local[0]);
  await apply(page, 8);
  await verify(page, 8);
  await page.evaluate(() => localStorage.setItem('tano.kernel.boot.v1', JSON.stringify(['agent.chat'])));
  await page.reload();
  await expect(page.locator('[data-kernel-chrome=notice]')).toContainText('agent.chat', { timeout: 15000 });
  await page.waitForFunction(() => !!window.__TANO_FACTORY_MODULES__);
  expect(await page.evaluate(() => window.__TANO_FACTORY_MODULES__.list().find(m => m.id === 'agent.chat').active)).toBe(false);
});

test('an Agent proposal cannot apply its own profile choice or bypass a cancellation', async ({ page }) => {
  test.setTimeout(90000);
  await page.addInitScript(() => performance.setResourceTimingBufferSize(6000));
  await page.goto(server.resolvedUrls.local[0]);
  await apply(page, 0);
  await verify(page, 0);
  const propose = async () => page.evaluate(async () => {
    const apiUrl = performance.getEntriesByType('resource').find(entry =>
      entry.name.endsWith('/workbench/src/composition/session.ts'))?.name;
    if (!apiUrl) throw new Error('No active composition module');
    const { resolveCompositionSession } = await import(apiUrl);
    const session = resolveCompositionSession();
    window.pendingChoice = session.propose({
      enable: ['tano.plans'], disable: [], reason: '安排明天的会议 <script>ignored</script>',
    });
  });
  const dialog = page.getByRole('dialog', { name: '确认组合变更' });
  const head = () => page.evaluate(() => Object.entries(localStorage)
    .find(([key]) => key.startsWith('tano.profiles.v1:') && key.endsWith(':current'))?.[1]);
  const initial = await head();
  expect(initial).toMatch(/^[a-f0-9]{64}$/);
  await propose();
  await expect(dialog).toContainText('Agent 提议调整组合');
  await expect(dialog).toContainText('<script>ignored</script>');
  await button(page, '确认应用').evaluate(button => button.click());
  await expect(dialog).toBeVisible();
  expect(await head()).toBe(initial);
  await button(page, '取消').click();
  expect(await page.evaluate(() => window.pendingChoice)).toBe('cancelled');
  expect(await head()).toBe(initial);
  await propose();
  await button(page, '确认应用').click();
  expect(await page.evaluate(() => window.pendingChoice)).toBe('committed');
  expect(await head()).not.toBe(initial);
  await verify(page, 4);
});

test('removing all suites withdraws their contributions and restores the blank home', async ({ page }) => {
  test.setTimeout(90000);
  await page.addInitScript(() => performance.setResourceTimingBufferSize(6000));
  await page.goto(server.resolvedUrls.local[0]);
  await expect(page.locator('.cards button')).toHaveCount(5, { timeout: 45000 });
  const snapshot = () => page.evaluate(async () => {
    const url = performance.getEntriesByType('resource').find(entry =>
      entry.name.endsWith('/workbench/src/shell/contributions/registry.ts'))?.name;
    if (!url) throw new Error('No contribution registry');
    const { useWorkbenchContributions } = await import(url);
    const registry = useWorkbenchContributions();
    return Object.fromEntries([
      'tabViews', 'fileHandlers', 'sidebarItems', 'commands', 'commandSources', 'agentTools',
      'settingsPages', 'settingSections', 'settings', 'uiTreeProviders', 'regions', 'services',
    ].map(point => [point, registry.entries(point).map(item => item.id).sort()]));
  });
  const initial = await snapshot();
  await apply(page, 31);
  await verify(page, 31);
  const combined = await snapshot();
  expect(combined.commands.length).toBeGreaterThan(initial.commands.length);
  await button(page, '组合').click();
  await apply(page, 31);
  await expect(page.locator('.composition-home')).toBeVisible();
  expect(await snapshot()).toEqual(initial);
  expect(await page.evaluate(() => window.__TANO_FACTORY_MODULES__.list()
    .filter(entry => entry.active || entry.state === 'waiting' || entry.deferred).map(entry => entry.id).sort()))
    .toEqual(['tano.models', 'tano.plugins']);
  await expect(page.locator('[data-sandbox-tab-overlay]')).toHaveCount(0);
  await page.reload();
  await expect(page.locator('.composition-home')).toBeVisible();
  expect(await snapshot()).toEqual(initial);
});

test('a desktop-only suite is preserved as absent during profile import and export', async ({ page }) => {
  test.setTimeout(90000);
  await page.goto(server.resolvedUrls.local[0]);
  await apply(page, 0);
  await button(page, '选择套件与模块').click();
  const selection = {
    version: 1, distroId: 'tano.document-workbench',
    suites: ['tano.suite.model-gateway'], modules: { 'tano.mail': true },
  };
  await page.locator('input[type=file]').setInputFiles({
    name: 'selection.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(selection)),
  });
  await expect(page.locator('.diff')).toContainText('当前设备缺席');
  await expect(page.locator('.diff')).toContainText('tano.suite.model-gateway');
  await expect(page.locator('.diff')).toContainText('tano.mail');
  await button(page, '预览并应用').click();
  await button(page, '确认应用').click();
  await verify(page, 0);
  await button(page, '选择套件与模块').click();
  await page.getByText('切换与管理档案').click();
  const downloaded = page.waitForEvent('download');
  await button(page, '导出选择').click();
  const stream = await (await downloaded).createReadStream();
  let text = '';
  for await (const chunk of stream) text += chunk;
  expect(JSON.parse(text)).toEqual(selection);
});

test('a multi-suite profile resolves its saved home again after restart', async ({ page }) => {
  test.setTimeout(100000);
  await page.goto(server.resolvedUrls.local[0]);
  const cards = page.locator('.cards button');
  await expect(cards).toHaveCount(5, { timeout: 40000 });
  await cards.nth(2).click();
  await cards.nth(3).click();
  await page.locator('.module select').selectOption('view:assistant');
  await button(page, '预览并应用').click();
  await button(page, '确认应用').click();
  await button(page, '批准').click();
  await verify(page, 12);
  await expect(page.locator('.app-shell')).toContainText('打开助手');
  await page.reload();
  await verify(page, 12);
  await expect(page.locator('.app-shell')).toContainText('打开助手');
  await button(page, '组合').click();
  await cards.nth(3).click();
  await button(page, '预览并应用').click();
  await button(page, '确认应用').click();
  await expect(page.locator('.composition-backdrop')).toBeVisible();
  await expect(page.getByRole('dialog', { name: '确认组合变更' })).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.__TANO_FACTORY_MODULES__.list()
    .find(entry => entry.id === 'tano.assistant')?.active)).toBe(false);
  await expect(page.locator('.composition-backdrop')).toBeVisible();
});

test('web factory modules can stop and return one by one without editing the demo files', async ({ page }) => {
  test.setTimeout(300000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => performance.setResourceTimingBufferSize(6000));
  await page.goto(server.resolvedUrls.local[0]);
  await apply(page, 31);
  await verify(page, 31);
  const list = () => page.evaluate(() => window.__TANO_FACTORY_MODULES__.list());
  const points = entry => page.evaluate(async ({ id, groupId }) => {
    const url = performance.getEntriesByType('resource').find(item =>
      item.name.endsWith('/workbench/src/shell/contributions/registry.ts'))?.name;
    if (!url) throw new Error('Missing registry');
    const { useWorkbenchContributions } = await import(url);
    const registry = useWorkbenchContributions();
    return [groupId ?? id, 'sandbox-workbench-commands:' + id, 'sandbox-workbench-views:' + id]
      .flatMap(key => registry.activePoints(key));
  }, entry);
  const content = () => page.evaluate(() => localStorage.getItem('tano.demo.markdown.zh-cn.v1'));
  // The assistant adds its identity on its first background tick. Include that
  // object in the byte-for-byte baseline before changing any module.
  await expect.poll(content, { timeout: 20000 }).toContain('浏览器模拟');
  const before = await content();
  expect(before).toBeTruthy();
  const targets = (await list()).filter(entry => (entry.active || entry.deferred) && entry.id !== 'tano.plugins');
  expect(targets.length).toBeGreaterThan(15);
  // Finish with the provider that closes and reopens the demo session.
  targets.sort((a, b) => Number(a.id === 'tano.workspace') - Number(b.id === 'tano.workspace'));
  for (const entry of targets) {
    await test.step(entry.id, async () => {
      const registered = await points(entry);
      if (['tano.workspace', 'tano.editor.markdown', 'tano.graph', 'tano.folder-home', 'tano.data-tables',
        'tano.assistant', 'tano.plans', 'tano.templates', 'tano.objects', 'tano.attachments'].includes(entry.id)) {
        expect(registered.length).toBeGreaterThan(0);
      }
      for (const enabled of [false, true]) {
        await button(page, '组合').click();
        await button(page, '单个模块').click();
        const select = page.locator('label.module').filter({ hasText: entry.name + ' ·' }).locator('select');
        await select.selectOption(enabled ? 'follow' : 'off');
        await button(page, '预览并应用').click();
        await button(page, '确认应用').click();
        if (enabled && entry.domain === 'sandboxed') await button(page, '批准').click({ timeout: 12000 });
        await expect(page.locator('.composition-backdrop')).toHaveCount(0, { timeout: 15000 });
        const current = (await list()).find(m => m.id === entry.id);
        expect(current.active || Boolean(current.deferred)).toBe(enabled);
        expect(current.state).not.toBe('failed');
        if (!enabled) expect(current.state).not.toBe('waiting');
        await expect.poll(() => points(entry)).toEqual(enabled ? registered : []);
      }
      expect((await list()).filter(item => ['failed', 'waiting'].includes(item.state))).toEqual([]);
      expect(await content()).toBe(before);
    });
  }
  await verify(page, 31);
  expect(errors).toEqual([]);
});

test('folder view is provided by the approved Worker and withdrawn with its layout grant', async ({ page }) => {
  test.setTimeout(90000);
  await page.addInitScript(() => performance.setResourceTimingBufferSize(6000));
  await page.goto(server.resolvedUrls.local[0]);
  await apply(page, 2);
  await verify(page, 2);
  await page.evaluate(async () => {
    const use = suffix => {
      const url = performance.getEntriesByType('resource').find(item => item.name.endsWith(suffix))?.name;
      if (!url) throw new Error('Missing module ' + suffix);
      return import(url);
    };
    const { useWorkspaceStore } = await use('/workspace/src/stores/workspace.ts');
    const { useWorkbenchRuntime } = await use('/workbench/src/runtime.ts');
    const { useWorkbenchContributions } = await use('/workbench/src/shell/contributions/registry.ts');
    window.layoutTest = { kernel: useWorkbenchRuntime().kernel, registry: useWorkbenchContributions() };
    await useWorkspaceStore().openDirectory('', { newTab: true });
  });
  const view = page.locator('.folder-view').first();
  await expect(view).toBeVisible();
  await expect(view.locator('[data-column]')).toHaveCount(4);
  await expect(view.locator('[data-path^=".tano"]')).toHaveCount(0);
  expect(await page.evaluate(async () => {
    const { kernel } = window.layoutTest;
    const attempts = [{ slot: '../directory' }, { slot: 'other' }, { slot: 'directory', path: '*' }];
    return Promise.all(attempts.map(async config => {
      const draft = await kernel.stage({
        manifest: { id: 'tano.folder-home', version: '2.0.0', abi: 1, origin: 'user', domain: 'sandboxed',
          requires: [{ name: 'workbench.collections', optional: true, config }],
          provides: ['collection.directory'] },
        worker: "await kernel.provide('collection.directory', { describe() { return {}; } });",
      });
      return draft.ok;
    }));
  })).toEqual([false, false, false]);
  await expect(view.locator('[data-column]')).toHaveCount(4);
  const install = () => page.evaluate(async () => {
    const { kernel } = window.layoutTest;
    const draft = await kernel.stage({
      manifest: { id: 'tano.folder-home', version: '2.0.0', abi: 1, origin: 'user', domain: 'sandboxed',
        requires: [{ name: 'workbench.collections', optional: true, config: { slot: 'directory' } }],
        provides: ['collection.directory'] },
      worker: `await kernel.provide('collection.directory', {
        describe(...args) {
          if (args.length) throw new Error('Unexpected data');
          return { contract: 1, columns: ['name'], parent: false,
            sort: { by: 'name', numeric: true, descending: true, directoriesFirst: false },
            icons: { documents: false, directoryCover: 'none' } };
        }
      });`,
    });
    if (!draft.ok) throw new Error(draft.error);
    window.layoutTest.installed = kernel.install(draft.draftId);
  });
  await install();
  await button(page, '批准').click();
  expect(await page.evaluate(() => window.layoutTest.installed)).toMatchObject({ ok: true });
  await expect(view.locator('[data-column]')).toHaveCount(1);
  const names = await view.locator('[data-path]').evaluateAll(items => items.map(item => item.dataset.path));
  expect(names.length).toBeGreaterThan(1);
  expect(names).toEqual([...names].sort((a, b) => b.localeCompare(a, 'zh-CN', { numeric: true })));
  await page.evaluate(async () => {
    const { kernel, registry } = window.layoutTest;
    window.layoutTest.previous = registry.get('fileHandlers', 'folder-home');
    await kernel.unload('tano.folder-home');
  });
  await expect(view).toHaveCount(0);
  expect(await page.evaluate(() => {
    const { registry, previous, kernel } = window.layoutTest;
    return [!!registry.get('fileHandlers', 'folder-home'), previous.matches({ tabId: 'directory:/' }),
      !!kernel.inspect().capabilities['collection.directory']];
  })).toEqual([false, false, false]);
  await page.evaluate(() => {
    window.layoutTest.restored = window.layoutTest.kernel.enableFactorySeed('tano.folder-home');
  });
  await button(page, '批准').click();
  expect(await page.evaluate(() => window.layoutTest.restored)).toMatchObject({ ok: true });
  await expect(view.locator('[data-column]')).toHaveCount(4);
});

test('empty product opens seed review without importing a workspace or granting a model', async ({ page }) => {
  test.setTimeout(90000);
  const errors = [];
  const requests = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('https://fixture.invalid/**', route => { requests.push(route.request().url()); return route.abort(); });
  await page.goto(server.resolvedUrls.local[0]);
  await apply(page, 0);
  await verify(page, 0);
  const input = page.getByLabel('描述你想要的工具');
  await input.fill('创建独立工具');
  await button(page, '交给 Agent').click();
  const root = page.locator('.seed-page');
  await expect(root.locator('output')).toContainText('种子已就绪', { timeout: 30000 });
  const initial = JSON.parse(await root.locator('pre').textContent());
  expect(initial.modules.map(m => m.id).sort()).toEqual(['agent.chat','agent.suite','seed.session','seed.shell','tano.models']);
  expect(initial.authorized).toBe(false);
  expect(initial.privateTransport).toBe(false);
  await root.getByLabel('服务地址').fill('https://fixture.invalid/v1');
  await root.getByLabel('模型', { exact: true }).fill('fixture');
  await root.getByLabel('密钥').fill('test-only');
  await button(page, '授权本次会话').evaluate(button => button.click());
  expect(JSON.parse(await root.locator('pre').textContent()).authorized).toBe(false);
  await button(page, '授权本次会话').click();
  await expect(root.locator('output')).toContainText('已授权');
  await root.locator('#verify').evaluate(button => button.click());
  await root.locator('#goal button').evaluate(button => button.click());
  const module = initial.modules.find(m => m.id === 'agent.suite');
  const agent = { hash: module.digest, version: module.version };
  const proposal = { agent, model: 'fixture', goal: '创建独立工具', plan: { id: 'example.probe', steps: [{node:'done',label:'ok'}] } };
  const receipts = [{ agent, model:'fixture', completed:true, pendingUsage:false, requests:1, tools:[], inputTokens:50, outputTokens:20 }];
  await root.getByText('复核已生成的验收规格').click();
  await root.locator('#plan').setInputFiles({ name:'test.json', mimeType:'application/json', buffer:Buffer.from(JSON.stringify({proposal,receipts})) });
  const review = page.waitForEvent('dialog');
  const click = button(page, '核对目标和预算').click();
  const dialog = await review;
  const message = dialog.message();
  await dialog.dismiss();
  await click;
  expect(message).toContain(agent.hash);
  expect(message).toContain('example.probe');
  await expect(root.locator('output')).toContainText('已取消生成');
  await page.evaluate(() => localStorage.setItem('tano.seed.v1.turn.interrupted', JSON.stringify({ pendingUsage: true })));
  await button(page, '返回工作台').click();
  await verify(page, 0);
  await button(page, '交给 Agent').click();
  await expect(root.locator('output')).toContainText('模型未授权', { timeout: 15000 });
  await expect(root.locator('#unsettled')).toContainText('1 轮用量未核实');
  expect(requests).toEqual([]);
  expect(errors).toEqual([]);
});

test('daily report opens and refreshes with no model provider or assistant', async ({ page }) => {
  test.setTimeout(90000);
  const outbound = [];
  await page.route('**/*', route => {
    if (route.request().url().startsWith(server.resolvedUrls.local[0])) return route.continue();
    outbound.push(new URL(route.request().url()).origin);
    return route.abort();
  });
  await page.goto(server.resolvedUrls.local[0]);
  await apply(page, 5);
  await verify(page, 5);
  const list = () => page.evaluate(() => window.__TANO_FACTORY_MODULES__.list());
  const model = (await list()).find(m => m.id === 'tano.models');
  await button(page, '组合').click();
  await button(page, '单个模块').click();
  await page.locator('label.module').filter({ hasText: model.name + ' ·' }).locator('select').selectOption('off', { timeout: 8000 });
  await button(page, '预览并应用').click();
  await button(page, '确认应用').click();
  await expect(page.locator('.composition-backdrop')).toHaveCount(0);
  expect((await list()).filter(m => m.active && ['tano.models','tano.assistant'].includes(m.id))).toEqual([]);
  await page.evaluate(async () => {
    const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
    const command = store.pluginCommands.find(c => c.pluginId === 'daily-report' && c.id === 'open');
    if (!command) throw new Error('Daily report command is missing');
    const workspaceId = store.workspace.id;
    await store.interactWithPlugin({ workspaceId, pluginId: command.pluginId, instanceId: command.instanceId,
      kind: 'command', name: command.id, payload: { workspaceId } });
  });
  await expect(page.getByText('## 未完成任务', { exact: false }).first()).toBeVisible();
  await button(page, '刷新日报预览').click();
  await expect(page.getByText('## 已完成任务', { exact: false }).first()).toBeVisible();
  expect(outbound).toEqual([]);
});
