// SPDX-License-Identifier: Apache-2.0
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { test, expect } from '@playwright/test';
import { zipSync, strToU8 } from 'fflate';

const ARTIFACT_DIR = resolve(import.meta.dirname, '../../../artifacts/plugins/tano-import');

test.use({
  locale: 'zh-CN',
  channel: process.platform === 'win32' ? 'msedge' : undefined,
});

async function waitForWorkbenchReady(page) {
  await page.waitForFunction(() => {
    const store = document
      .querySelector('#app[data-v-app], #app > [data-v-app]')
      ?.__vue_app__?.config.globalProperties.$pinia?._s.get('workspace');
    return Boolean(
      store?.workspace &&
        store.workspace.files?.length > 0 &&
        !store.workspaceLoading?.objects &&
        !store.workspaceLoading?.plugins,
    );
  });
  await expect(page.getByRole('textbox', { name: 'Markdown 文档编辑器', exact: true })).toBeVisible();
}

async function listWorkspaceFilePaths(page) {
  return page.evaluate(() => {
    const store = document
      .querySelector('#app[data-v-app], #app > [data-v-app]')
      .__vue_app__.config.globalProperties.$pinia._s.get('workspace');
    return store.workspace.files
      .map((f) => f.path)
      .filter((p) => p !== '.tano' && !p.startsWith('.tano/'))
      .sort();
  });
}

function createSampleSiyuanZipBuffer() {
  const syDoc = {
    ID: '20261211090000-e2edoc1',
    Spec: '2',
    Type: 'NodeDocument',
    Properties: {
      id: '20261211090000-e2edoc1',
      title: '思源浏览器验收笔记',
    },
    Children: [
      {
        Type: 'NodeHeading',
        HeadingLevel: 2,
        Children: [{ Type: 'NodeText', Data: '核心验证' }],
      },
      {
        Type: 'NodeParagraph',
        Children: [
          { Type: 'NodeText', Data: '来自沙箱模块 ' },
          { Type: 'NodeTextMark', TextMarkType: 'code', TextMarkTextContent: 'import-source-siyuan' },
          { Type: 'NodeText', Data: ' 的实时转换结果。' },
        ],
      },
      {
        Type: 'NodeParagraph',
        Children: [
          {
            Type: 'NodeImage',
            Children: [
              { Type: 'NodeLinkText', Data: '超过 400 KiB 附件' },
              { Type: 'NodeLinkDest', Data: 'assets/large-image.png' },
            ],
          },
        ],
      },
    ],
  };

  // Minimal valid 1x1 PNG header padded to 460 KiB (> 400 KiB sandbox limit)
  const pngHeader = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  ]);
  const largeAttachment = new Uint8Array(460 * 1024);
  largeAttachment.set(pngHeader, 0);

  const zipped = zipSync({
    '20261211090000-e2edoc1.sy': strToU8(JSON.stringify(syDoc)),
    'assets/large-image.png': largeAttachment,
  });
  return Buffer.from(zipped);
}

test('imports a .sy.zip with >400 KiB attachment via sandboxed import-source-siyuan, cancels cleanly, and toggles tano.import unload/reload', async ({
  page,
}) => {
  test.setTimeout(90000);
  mkdirSync(ARTIFACT_DIR, { recursive: true });

  const pageErrors = [];
  page.on('pageerror', (err) => {
    pageErrors.push(err.message);
    console.error('[pageerror]', err.message);
  });
  page.on('console', (msg) => {
    if (msg.type() === 'error' || msg.type() === 'warning') {
      console.log(`[console.${msg.type()}]`, msg.text());
    }
  });

  const baseUrl = process.env.TANO_E2E_URL || 'http://127.0.0.1:43845';
  await page.setViewportSize({ width: 1440, height: 940 });
  await page.goto(baseUrl);
  await waitForWorkbenchReady(page);

  const initialFiles = await listWorkspaceFilePaths(page);

  // 1. Open workspace menu -> expand 更多操作 -> click Import
  await page.locator('.workspace-picker').first().click();
  await page.locator('#workspace-menu').getByText('更多操作').click();
  const importMenuBtn = page.locator('[data-autp-id="workspace-menu-import"]');
  await expect(importMenuBtn).toBeVisible();
  await importMenuBtn.click();

  const dialog = page.locator('[data-autp-id="import-dialog"]');
  await expect(dialog).toBeVisible();

  // Wait for sandboxed `import-source-siyuan` to register and appear in the Import Panel!
  const siyuanSourceBtn = page.locator('[data-autp-id="import-source-siyuan"]');
  await expect(siyuanSourceBtn).toBeVisible({ timeout: 15000 });
  await siyuanSourceBtn.scrollIntoViewIfNeeded();
  await page.waitForTimeout(400);
  await page.screenshot({ path: resolve(ARTIFACT_DIR, '01-import-sources.png') });

  // 2. Upload .sy.zip with > 400 KiB attachment -> preview ONLY (must not write any workspace files!)
  const zipBuffer = createSampleSiyuanZipBuffer();
  const fileInput = dialog.locator('input[type="file"]');
  await fileInput.setInputFiles({
    name: 'SiyuanDemo.sy.zip',
    mimeType: 'application/zip',
    buffer: zipBuffer,
  });

  const submitBtn = page.locator('[data-autp-id="import-submit-button"]');
  await expect(submitBtn).toBeVisible({ timeout: 15000 });
  await expect(dialog).toContainText('20261211090000-e2edoc1.sy');
  // Optional typeset is disabled by default -> option must stay hidden when provider is absent!
  await expect(page.locator('[data-autp-id="import-option-typeset"]')).toHaveCount(0);
  await page.screenshot({ path: resolve(ARTIFACT_DIR, '02-import-preview.png') });

  // Confirm zero workspace files were mutated during preview
  expect(await listWorkspaceFilePaths(page)).toEqual(initialFiles);

  // 3. Cancel after preview -> still zero workspace files mutated!
  await page.locator('[data-autp-id="import-cancel-button"]').click();
  await expect(submitBtn).toHaveCount(0);
  expect(await listWorkspaceFilePaths(page)).toEqual(initialFiles);

  // 4. Re-upload .sy.zip and confirm import -> writes converted Markdown + > 400 KiB attachment!
  await fileInput.setInputFiles({
    name: 'SiyuanDemo.sy.zip',
    mimeType: 'application/zip',
    buffer: zipBuffer,
  });
  await expect(submitBtn).toBeVisible({ timeout: 15000 });
  await submitBtn.click();

  await expect(dialog.locator('.import-record')).toBeVisible({ timeout: 15000 });
  await expect(dialog).toContainText('SiyuanDemo/思源浏览器验收笔记.md');
  await page.screenshot({ path: resolve(ARTIFACT_DIR, '03-import-completed.png') });

  const afterImportFiles = await listWorkspaceFilePaths(page);
  expect(afterImportFiles).toContain('SiyuanDemo/思源浏览器验收笔记.md');
  expect(afterImportFiles.some((p) => p.endsWith('.png'))).toBe(true);

  // Close import modal
  await page.locator('[data-autp-id="import-close-button"]').click();
  await expect(dialog).toHaveCount(0);

  // 5. Disable tano.import in Settings -> 功能模块 -> verify Import entry disappears cleanly!
  await page.locator('.workspace-picker').first().click();
  await page.getByRole('menuitem', { name: '设置' }).or(page.getByRole('button', { name: '设置', exact: true })).click();
  const manageNav = page
    .locator('[data-settings-nav="modules.manage"]')
    .or(page.getByRole('button', { name: '功能模块', exact: true }));
  await expect(manageNav).toBeVisible();
  await manageNav.click();

  const importToggle = page.locator('[data-autp-id="settings-module-toggle-tano.import"]');
  await expect(importToggle).toBeVisible();
  await expect(importToggle).toHaveAttribute('aria-checked', 'true');
  await importToggle.click();
  await expect(importToggle).toHaveAttribute('aria-checked', 'false');

  await page.keyboard.press('Escape');
  await expect(manageNav).toBeHidden();

  await page.locator('.workspace-picker').first().click();
  await page.locator('#workspace-menu').getByText('更多操作').click();
  await expect(page.locator('[data-autp-id="workspace-menu-import"]')).toHaveCount(0);

  // 6. Re-enable tano.import -> Import entry reappears cleanly! (#workspace-menu is already open)
  await page.getByRole('menuitem', { name: '设置' }).or(page.getByRole('button', { name: '设置', exact: true })).click();
  await expect(manageNav).toBeVisible();
  await manageNav.click();
  await importToggle.click();
  await expect(importToggle).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('Escape');
  await expect(manageNav).toBeHidden();

  await page.locator('.workspace-picker').first().click();
  await page.locator('#workspace-menu').getByText('更多操作').click();
  await expect(page.locator('[data-autp-id="workspace-menu-import"]')).toBeVisible();

  expect(pageErrors).toEqual([]);
});
