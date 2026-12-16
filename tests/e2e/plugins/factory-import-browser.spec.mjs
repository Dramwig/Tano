import { expect, test } from '@playwright/test';
import { captureThemes, inspectPlugin, reloadBuiltin, toggleBuiltin, workspaceSnapshot } from '../../fixtures/factory-plugin.mjs';

const origin = process.env.TANO_PLUGIN_TEST_URL ?? 'http://127.0.0.1:43845';
async function open(page, id, view) {
  await page.evaluate(([id, view]) => {
    const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
    return store.openPluginView(id, view);
  }, [id, view]);
}

test.beforeEach(async ({ page }) => {
  await page.goto(origin);
  await expect(page.getByRole('textbox', { name: 'Markdown 文档编辑器', exact: true })).toBeVisible({ timeout: 20000 });
  // The demo's first agent tick writes a person object independently of either plugin.
  // Wait before enabling the plugin so both snapshots include that file and object.
  await page.waitForFunction(() => {
    const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
    return store.objects.some(({ object }) => object.type === 'person' && object.properties.memberKind === 'agent');
  });
});

test('built-in GitHub preview rejects invalid targets and exposes an offline M3 source', async ({ page }) => {
  const id = 'github-importer';
  const before = await workspaceSnapshot(page);
  await toggleBuiltin(page, expect, id, true);
  await open(page, id, 'import');
  await expect(page.getByText(/浏览器演示请在工作区/)).toBeVisible();
  await inspectPlugin(page, expect, '读取并预览');
  await captureThemes(page, id);
  await page.getByRole('textbox', { name: /仓库（owner/ }).fill('owner/..');
  await page.getByRole('button', { name: '读取并预览' }).click();
  await expect(page.getByText(/请输入有效仓库/)).toBeVisible();
  expect(await workspaceSnapshot(page)).toEqual(before);
  await reloadBuiltin(page, expect, id);
  await page.locator('.workspace-picker').first().click();
  await page.locator('#workspace-menu').getByText('更多操作').click();
  await page.locator('[data-autp-id="workspace-menu-import"]').click();
  const dialog = page.locator('[data-autp-id="import-dialog"]');
  const source = dialog.locator('[data-autp-id="import-source-github-issue"]');
  await expect(source).toBeVisible({ timeout: 15000 });
  const chooser = page.waitForEvent('filechooser');
  await source.click();
  await (await chooser).setFiles({ name: 'test.github-issue.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ html_url: 'https://github.com/owner/repo/issues/7', number: 7, title: '工作记录', body: '示例正文' })) });
  const submit = dialog.locator('[data-autp-id="import-submit-button"]');
  await expect(submit).toBeEnabled();
  await page.screenshot({ path: 'artifacts/plugins/github-importer/preview.png' });
  expect(await workspaceSnapshot(page)).toEqual(before);
  await submit.click();
  await expect.poll(() => page.evaluate(() => {
    const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
    return store.workspace.files.some(file => file.path.endsWith('GitHub-owner-repo-7.md'));
  })).toBe(true);
});

test('built-in daily report offers a read-only draft and states the online requirement', async ({ page }) => {
  const id = 'daily-report';
  await toggleBuiltin(page, expect, id, true);
  await open(page, id, 'report');
  await expect(page.getByText(/后台定时保存仅限在线工作区/)).toBeVisible();
  await inspectPlugin(page, expect, '刷新日报预览');
  await page.getByRole('button', { name: '刷新日报预览' }).click();
  const report = page.locator('.plugin-surface pre');
  await expect(report).toContainText('最近更新的文档');
  await captureThemes(page, id);
  await reloadBuiltin(page, expect, id);
  await open(page, id, 'report');
  await expect(report).toContainText('工作区日报');
});
