import { test, expect } from '@playwright/test';
import { factoryPluginTestUrl, toggleBuiltin } from '../../fixtures/factory-plugin.mjs';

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
    await page.goto(factoryPluginTestUrl);
    await waitForWorkbenchReady(page);
    coldStarts.push(Math.round(performance.now() - t0));
    await context.close();
  }

  const sortedStarts = [...coldStarts].sort((a, b) => a - b);
  const medianColdStartMs = sortedStarts[Math.floor(sortedStarts.length / 2)];
  console.log(`[F0 cold-start] runs=${JSON.stringify(coldStarts)}ms median=${medianColdStartMs}ms`);
  expect(excalidrawBundleFetchedAtBoot).toBe(false);
  expect(medianColdStartMs).toBeGreaterThan(0);

  // 2. Toggle every factory trusted module (Settings -> 功能模块 -> 模块管理) & factory sandboxed modules through their market and settings entry points
  const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1440, height: 940 } });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  await page.goto(factoryPluginTestUrl);
  await waitForWorkbenchReady(page);
  const filesBefore = await snapshotWorkspaceFiles(page);
  const workspaceModule = await page.evaluate(() =>
    window.__TANO_FACTORY_MODULES__.list().find(item => item.id === 'tano.workspace'));
  expect(workspaceModule, workspaceModule?.lastError).toMatchObject({ active: true });

  // Open Settings -> 功能模块 via sidebar settings button
  await page.getByRole('button', { name: '设置', exact: true }).click();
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

  await toggleBuiltin(page, expect, 'excalidraw', true);
  await toggleBuiltin(page, expect, 'excalidraw', false);
  const market = page.locator('.plugin-center:not(.plugin-center-sidebar)');
  for (const id of ['kanban', 'task-insights', 'github-importer', 'daily-report']) {
    await expect(market.locator('[data-autp-id="market-install-' + id + '"]')).toBeVisible();
  }
  await market.getByRole('button', { name: '已安装 0', exact: true }).click();
  const builtins = market.locator('details.builtin-distro-section');
  await expect(builtins).not.toHaveAttribute('open');
  await builtins.locator('summary').click();
  for (const id of ['presentation-preview', 'word-preview']) {
    const toggle = builtins.locator('[data-autp-id="market-builtin-toggle-' + id + '"]');
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
  }
  const developer = market.getByRole('button', { name: '开发者', exact: true });
  const enableDeveloper = market.getByRole('button', { name: '开启开发者模式以导入或开发插件', exact: true });
  await expect(developer.or(enableDeveloper).first()).toBeVisible();
  if (await developer.isVisible()) await developer.click();
  else await enableDeveloper.click();
  const experimental = market.locator('[data-autp-id="market-experimental-toggle-agent.chat"]');
  await expect(experimental).toBeVisible();
  await expect(experimental).toHaveAttribute('aria-checked', 'false');

  const filesAfter = await snapshotWorkspaceFiles(page);
  expect(filesAfter).toEqual(filesBefore);
  expect(pageErrors).toEqual([]);
  await context.close();
});
