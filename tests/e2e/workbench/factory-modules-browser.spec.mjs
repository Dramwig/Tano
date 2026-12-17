import { test, expect } from '@playwright/test';

async function waitForWorkbenchReady(page) {
  await page.waitForFunction(() => {
    const store = document.querySelector('#app[data-v-app], #app > [data-v-app]')?.__vue_app__?.config.globalProperties.$pinia?._s.get('workspace');
    return Boolean(
      store?.workspace &&
        store.workspace.files?.length > 0 &&
        !store.workspaceLoading?.objects &&
        !store.workspaceLoading?.plugins,
    );
  });
  await expect(page.getByRole('textbox', { name: 'Markdown 文档编辑器', exact: true })).toBeVisible();
}

async function snapshotWorkspaceFiles(page) {
  return page.evaluate(async () => {
    const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
    const files = store.workspace.files
      .filter(
        (entry) =>
          entry.kind === 'file' &&
          (!entry.path.startsWith('.tano/') ||
            entry.path === '.tano/config.json' ||
            entry.path === '.tano/plugins.tano.json'),
      )
      .map((entry) => ({ path: entry.path, hash: entry.contentHash ?? '' }))
      .sort((a, b) => a.path.localeCompare(b.path));
    return files;
  });
}

test('toggles every factory trusted and sandboxed module without mutating workspace files or causing errors, and checks cold-start latency', async ({ browser }) => {
  test.setTimeout(90000);
  const coldStarts = [];
  let excalidrawBundleFetchedAtBoot = false;

  // 1. Measure cold-start median across 5 fresh contexts and confirm Excalidraw bundle is not fetched on startup.
  for (let i = 0; i < 5; i++) {
    const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1440, height: 940 } });
    const page = await context.newPage();
    page.on('request', (req) => {
      if (req.url().includes('excalidraw/bundle.tano-plugin.json')) {
        excalidrawBundleFetchedAtBoot = true;
      }
    });
    const t0 = performance.now();
    await page.goto(process.env.TANO_PLUGIN_TEST_URL ?? 'http://127.0.0.1:43845');
    await waitForWorkbenchReady(page);
    coldStarts.push(Math.round(performance.now() - t0));
    await context.close();
  }

  const sortedStarts = [...coldStarts].sort((a, b) => a - b);
  const medianColdStartMs = sortedStarts[Math.floor(sortedStarts.length / 2)];
  console.log(`[F0 cold-start] runs=${JSON.stringify(coldStarts)}ms median=${medianColdStartMs}ms`);
  expect(excalidrawBundleFetchedAtBoot).toBe(false);
  expect(medianColdStartMs).toBeGreaterThan(0);

  // 2. Toggle every factory trusted module (Settings -> 功能模块 -> 模块管理) & factory sandboxed module (Market -> 插件 -> 内置插件)
  const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1440, height: 940 } });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  await page.goto(process.env.TANO_PLUGIN_TEST_URL ?? 'http://127.0.0.1:43845');
  await waitForWorkbenchReady(page);
  const filesBefore = await snapshotWorkspaceFiles(page);
  const workspaceModule = await page.evaluate(() =>
    window.__TANO_FACTORY_MODULES__.list().find(item => item.id === 'tano.workspace'));
  expect(workspaceModule, workspaceModule?.lastError).toMatchObject({ active: true });

  // Open Settings -> 功能模块 via workspace menu button
  await page.locator('button[aria-label^="切换上下文"]').or(page.getByRole('button', { name: /切换上下文/ })).click();
  await page.getByRole('menuitem', { name: '设置' }).or(page.getByRole('button', { name: '设置', exact: true })).click();
  const manageNav = page
    .locator('[data-settings-nav="modules.manage"]')
    .or(page.getByRole('button', { name: '功能模块', exact: true }));
  await expect(manageNav).toBeVisible();
  await manageNav.click();

  const trustedToggles = page.locator('[data-autp-id^="settings-module-toggle-"]');
  const trustedCount = await trustedToggles.count();
  expect(trustedCount).toBeGreaterThanOrEqual(8);

  const trustedIds = [];
  for (let i = 0; i < trustedCount; i++) {
    const autpId = await trustedToggles.nth(i).getAttribute('data-autp-id');
    trustedIds.push(autpId.replace('settings-module-toggle-', ''));
  }

  // W35-18/19/20: a waiting module is still enabled until explicitly switched off.
  const toggleFor = id => page.locator(`[data-autp-id="settings-module-toggle-${id}"]`);
  const editorInfo = page.locator('[data-autp-id="settings-module-info-tano.editor.markdown"]');
  await expect(editorInfo).toContainText('同页');
  await toggleFor('tano.workspace').click();
  await expect(editorInfo).toContainText('workspace.buffers');
  await expect(toggleFor('tano.editor.markdown')).toHaveAttribute('aria-checked', 'true');
  await toggleFor('tano.editor.markdown').click();
  await expect(editorInfo).toContainText('个人设置');
  await toggleFor('tano.workspace').click();
  await expect(toggleFor('tano.editor.markdown')).toHaveAttribute('aria-checked', 'false');
  await toggleFor('tano.editor.markdown').click();
  await expect(toggleFor('tano.editor.markdown')).toHaveAttribute('aria-checked', 'true');

  // Disable and re-enable each factory trusted module one-by-one
  for (const id of trustedIds) {
    const toggle = page.locator(`[data-autp-id="settings-module-toggle-${id}"]`);
    const wasChecked = (await toggle.getAttribute('aria-checked')) === 'true';
    if (!wasChecked) continue;
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
  }

  // Close Settings
  await page.keyboard.press('Escape');
  await expect(manageNav).toBeHidden();

  // Open Market -> 插件 -> 内置插件 via store API / command palette
  await page.evaluate(() => {
    const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
    store.openPluginsTab({ section: 'plugins' });
  });
  const builtinSection = page.locator('[aria-label="内置插件"]');
  await expect(builtinSection).toBeVisible();

  for (const id of ['presentation-preview', 'word-preview', 'excalidraw']) {
    const toggle = builtinSection.locator(`[data-autp-id="market-builtin-toggle-${id}"]`);
    await expect(toggle).toBeVisible();
    const initial = await toggle.getAttribute('aria-checked');
    const toggled = initial === 'true' ? 'false' : 'true';
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', toggled);
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', initial);
  }

  for (const id of ['kanban', 'task-insights', 'github-importer', 'daily-report']) {
    const toggle = builtinSection.locator(`[data-autp-id="market-builtin-toggle-${id}"]`);
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
  }

  // Verify agent.chat appears in 内置插件 and starts disabled
  const agentChatToggle = builtinSection.locator('[data-autp-id="market-builtin-toggle-agent.chat"]');
  await expect(agentChatToggle).toBeVisible();
  await expect(agentChatToggle).toHaveAttribute('aria-checked', 'false');

  const filesAfter = await snapshotWorkspaceFiles(page);
  expect(filesAfter).toEqual(filesBefore);
  expect(pageErrors).toEqual([]);
  await context.close();
});
