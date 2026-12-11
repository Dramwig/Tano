// SPDX-License-Identifier: Apache-2.0
import { expect, test } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';

test.use({ locale: 'zh-CN', viewport: { width: 1440, height: 940 } });

const origin = process.env.TANO_PLUGIN_TEST_URL ?? 'http://127.0.0.1:43845';
const artifactDir = resolve('artifacts/plugins/typeset');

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
  await expect(page.getByRole('textbox', { name: 'Markdown 文档编辑器', exact: true })).toBeVisible({ timeout: 10000 });
}

async function openCommandPalette(page) {
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });
  await page.keyboard.press('Control+Shift+p');
  const palette = page.getByRole('dialog', { name: '命令中心', exact: true });
  await expect(palette).toBeVisible();
  const searchInput = palette.getByRole('combobox', { name: '搜索命令' });
  await expect(searchInput).toBeVisible();
  return searchInput;
}

test('typeset browser acceptance: opt-in enable, format + single-step Ctrl+Z undo, external edit safety, folder preview, AUTP, unload & reload', async ({ page }) => {
  test.setTimeout(90000);
  await mkdir(artifactDir, { recursive: true });

  const pageErrors = [];
  let typesetFetchedAtBoot = false;
  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('request', (req) => {
    if (req.url().includes('typeset/bundle.tano-plugin.json')) {
      typesetFetchedAtBoot = true;
    }
  });

  await page.goto(origin);
  await waitForWorkbenchReady(page);
  expect(typesetFetchedAtBoot).toBe(false);

  // 1. Open Marketplace -> 内置插件 and enable typeset (defaults to disabled)
  await page.evaluate(() => {
    const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
    store.openPluginsTab({ section: 'plugins' });
  });
  const builtinSection = page.locator('[aria-label="内置插件"]');
  await expect(builtinSection).toBeVisible();
  const typesetToggle = builtinSection.locator('[data-autp-id="market-builtin-toggle-typeset"]');
  await expect(typesetToggle).toBeVisible();
  await expect(typesetToggle).toHaveAttribute('aria-checked', 'false');

  await typesetToggle.click();
  // Approve kernel trust dialog if shown
  const trustApprove = page.getByRole('button', { name: /授权|允许|批准|继续启用/ });
  if (await trustApprove.isVisible({ timeout: 1500 }).catch(() => false)) {
    await trustApprove.click();
  }
  await expect(typesetToggle).toHaveAttribute('aria-checked', 'true');

  // 2. Create & open a messy Chinese Markdown document in source mode for deterministic Ctrl+Z verification
  const originalContent = '# 标题1\n中文English,太棒了!!\n\n\n结尾测试';
  const expectedFormatted = '# 标题 1\n\n中文 English，太棒了！\n\n结尾测试\n';

  const docId = await page.evaluate(async (content) => {
    const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
    await store.create('排版测试', true);
    await store.create('排版测试/typeset-demo.md', false, content);
    const created = store.workspace.files.find((f) => f.path === '排版测试/typeset-demo.md');
    await store.openFile(created);
    return created.id;
  }, originalContent);

  // Wait for Markdown editor to finish mounting, then switch to source mode for deterministic Ctrl+Z verification
  const editorTextbox = page.getByRole('textbox', { name: 'Markdown 文档编辑器', exact: true });
  await expect(editorTextbox).toBeVisible({ timeout: 10000 });
  const sourceModeBtn = page.getByRole('button', { name: '切换源码模式', exact: true });
  await expect(sourceModeBtn).toBeVisible();
  await sourceModeBtn.click();
  await expect(page.locator('.cm-content')).toBeVisible({ timeout: 10000 });

  // Trigger "整理当前文档" via document menu (`menus: ["document"]`)
  const docActionsBtn = page.getByRole('button', { name: '文档操作', exact: true });
  await expect(docActionsBtn).toBeVisible();
  await docActionsBtn.click();
  const docMenuItem = page.getByRole('menuitem', { name: /整理当前文档/ });
  await expect(docMenuItem).toBeVisible();
  await docMenuItem.click();

  // Confirm dialog shows rule breakdown
  const confirmDialog = page.getByRole('dialog');
  await expect(confirmDialog).toBeVisible();
  await expect(confirmDialog).toContainText('中英文与数字间距');
  await expect(confirmDialog).toContainText('中文全角标点');
  await page.screenshot({ path: resolve(artifactDir, 'confirm-document.png'), fullPage: true });
  await confirmDialog.getByRole('button', { name: '应用整理', exact: true }).click();

  // Wait for document to become formatted
  await expect
    .poll(async () =>
      page.evaluate((id) => {
        const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
        return store.documents.find((d) => d.id === id)?.content ?? '';
      }, docId),
    )
    .toBe(expectedFormatted);

  // Single-step Ctrl+Z undo restores original content!
  await page.locator('.cm-content').click();
  await page.keyboard.press('ControlOrMeta+z');
  await expect
    .poll(async () =>
      page.evaluate((id) => {
        const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
        return store.documents.find((d) => d.id === id)?.content ?? '';
      }, docId),
    )
    .toBe(originalContent);
  // Flush the undone content to storage so folder scan sees the unformatted state
  await page.evaluate(async () => {
    const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
    await store.flush();
  });

  // 3. Create a second document in the same folder and run "整理文件夹" + external edit conflict check
  const conflictId = await page.evaluate(async () => {
    const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
    await store.create('排版测试/typeset-conflict.md', false, '外部冲突A测试\n');
    return store.workspace.files.find((f) => f.path === '排版测试/typeset-conflict.md').id;
  });

  const folderSearchInput = await openCommandPalette(page);
  await folderSearchInput.fill('整理文件夹');
  await page.getByRole('option').filter({ hasText: '整理文件夹' }).first().click();

  // Pick folder "排版测试/" in ui.pick dialog
  const pickDialog = page.getByRole('dialog');
  await expect(pickDialog).toBeVisible();
  await pickDialog.getByText('排版测试/', { exact: true }).click();

  // Wait for batch-preview iframe to render preview state
  const previewSurface = page.locator('[aria-label*="排版批量预览"]');
  const previewFrame = previewSurface
    .frameLocator('iframe[title="插件界面隔离容器"]')
    .frameLocator('iframe[title="插件自定义界面"]');
  await expect(previewFrame.locator('[data-autp-id="typeset-apply-selected"]')).toBeVisible();
  await expect(previewFrame.locator('.file-path', { hasText: '排版测试/typeset-demo.md' })).toBeVisible();
  await expect(previewFrame.locator('.file-path', { hasText: '排版测试/typeset-conflict.md' })).toBeVisible();

  // Expand diff comparison and capture light-mode screenshot
  await previewFrame.locator('[data-autp-id="typeset-file-0"] summary').click();
  await expect(previewFrame.locator('.diff-hunk').first()).toBeVisible();
  await page.screenshot({ path: resolve(artifactDir, 'batch-preview-light.png'), fullPage: true });

  // Switch to dark mode via host appearance preference so the isolated iframe receives dark theme tokens
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.waitForTimeout(250);
  await page.screenshot({ path: resolve(artifactDir, 'batch-preview-dark.png'), fullPage: true });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.waitForTimeout(150);

  // Simulate an external simultaneous edit to `typeset-conflict.md` BEFORE clicking confirm!
  await page.evaluate(async (id) => {
    const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
    const entry = store.workspace.files.find((f) => f.id === id);
    await store.openFile(entry);
    store.edit('外部同时修改的内容，绝不能丢失！\n');
    await store.flush();
    store.openPluginView('typeset', 'batch-preview');
  }, conflictId);

  // Apply selected files in batch preview
  await previewFrame.locator('[data-autp-id="typeset-apply-selected"]').click();
  const batchConfirm = page.getByRole('dialog');
  await expect(batchConfirm).toBeVisible();
  await batchConfirm.getByRole('button', { name: '开始整理', exact: true }).click();

  // Verify conflict file was NOT overwritten and is listed separately under conflicts!
  await expect(previewFrame.locator('[data-autp-id="typeset-conflicts"]')).toBeVisible();
  await expect(previewFrame.locator('[data-autp-id="typeset-conflicts"]')).toContainText('typeset-conflict.md');
  await expect(previewFrame.locator('[data-autp-id="typeset-applied"]')).toContainText('typeset-demo.md');

  const externalPreserved = await page.evaluate((id) => {
    const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
    return store.documents.find((d) => d.id === id)?.content ?? '';
  }, conflictId);
  expect(externalPreserved).toBe('外部同时修改的内容，绝不能丢失！\n');

  // 4. Inspect AUTP UI tree visibility for typeset
  const autpSummary = await page.evaluate(async () => {
    const app = document.querySelector('#app[data-v-app], #app > [data-v-app]')?.__vue_app__;
    const store = app?.config.globalProperties.$pinia?._s.get('workspace');
    const runtime = store?.pluginRuntime?.find((r) => r.id === 'typeset');
    const hasUiTreeProvider = Boolean(runtime?.views?.some((v) => v.id === 'batch-preview' && v.hasUiTreeProvider));
    return {
      status: runtime?.status ?? 'none',
      hasUiTreeProvider,
      commandCount: runtime?.commands?.length ?? 0,
      assistantToolCount: runtime?.assistantTools?.length ?? 0,
    };
  });
  expect(autpSummary.status).toBe('running');
  expect(autpSummary.hasUiTreeProvider).toBe(true);
  expect(autpSummary.commandCount).toBe(5);
  expect(autpSummary.assistantToolCount).toBe(2);

  // 5. Unload (disable) & reload typeset: commands/views removed, documents intact, clean reload
  await page.evaluate(() => {
    const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
    store.openPluginsTab({ section: 'plugins' });
  });
  await expect(typesetToggle).toBeVisible();
  await typesetToggle.click();
  await expect(typesetToggle).toHaveAttribute('aria-checked', 'false');

  // Verify runtime removed and document content intact
  const afterUnload = await page.evaluate(({ dId, cId }) => {
    const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
    const runtime = store.pluginRuntime.find((r) => r.id === 'typeset');
    return {
      runtimePresent: Boolean(runtime),
      demoContent: store.documents.find((d) => d.id === dId)?.content ?? '',
      conflictContent: store.documents.find((d) => d.id === cId)?.content ?? '',
    };
  }, { dId: docId, cId: conflictId });
  expect(afterUnload.runtimePresent).toBe(false);
  expect(afterUnload.demoContent).toBe(expectedFormatted);
  expect(afterUnload.conflictContent).toBe('外部同时修改的内容，绝不能丢失！\n');

  // Re-enable (reload) typeset cleanly
  await typesetToggle.click();
  if (await trustApprove.isVisible({ timeout: 1000 }).catch(() => false)) {
    await trustApprove.click();
  }
  await expect(typesetToggle).toHaveAttribute('aria-checked', 'true');
  expect(pageErrors).toEqual([]);
});
