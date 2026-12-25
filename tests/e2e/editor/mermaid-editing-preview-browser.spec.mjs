import { expect, test } from '@playwright/test';

const markdown = '# 编辑时预览\n\n点击图表展开源码，编辑时同步预览。\n\n```mermaid\nflowchart LR\n  A[Markdown file] --> B[Editor]\n  B --> C[Save changes]\n  C --> A\n```\n\n后续正文。\n';
const origin = process.env.TANO_MERMAID_TEST_URL || 'http://127.0.0.1:43845';

test('previews Mermaid source while typing and persists the independent setting', async ({ page }, testInfo) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    if (window.top === window) localStorage.setItem('tano.preference.locale', 'zh-CN');
  });
  await page.goto(origin);
  const setupDialog = page.locator('.composition-backdrop');
  const workspaceReady = () => document.querySelector('#app[data-v-app], #app > [data-v-app]')?.__vue_app__?.config.globalProperties.$pinia?._s.get('workspace')?.workspace;
  const landed = await Promise.race([
    setupDialog.waitFor({ state: 'visible', timeout: 20000 }).then(() => 'setup'),
    page.waitForFunction(workspaceReady, { timeout: 20000 }).then(() => 'workspace'),
  ]);
  if (landed === 'setup') {
    await setupDialog.locator('.cards button').first().click();
    await page.getByRole('button', { name: '预览并应用', exact: true }).click();
    await page.getByRole('button', { name: '确认应用', exact: true }).click();
    await expect.poll(async () => {
      const approve = page.getByRole('button', { name: '批准', exact: true });
      if (await approve.isVisible().catch(() => false)) await approve.click();
      return setupDialog.count();
    }, { timeout: 20000, intervals: [100, 200] }).toBe(0);
    await page.waitForFunction(workspaceReady);
  }
  await page.evaluate(async content => {
    const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
    await store.create('Mermaid 编辑预览.md', false, content);
  }, markdown);
  const prose = page.getByRole('textbox', { name: 'Markdown 文档编辑器', exact: true });
  await expect(prose.locator('.tano-mermaid-preview svg')).toBeVisible();
  await prose.locator('.tano-mermaid-preview').click();
  const source = prose.locator('pre[data-tano-live-source]');
  const preview = source.locator('.tano-live-mermaid-preview');
  await expect(preview.locator('svg')).toBeVisible();
  await expect(preview).toHaveCSS('background-color', 'rgb(21, 21, 21)');
  const checkBelowSource = async (block = source, popup = preview) => {
    await expect(popup).toHaveCSS('position', 'absolute');
    await expect.poll(() => popup.evaluate((element, anchorSelector) => {
      const anchor = element.closest(anchorSelector);
      const box = element.getBoundingClientRect();
      const anchorBox = anchor.getBoundingClientRect();
      return Math.abs(box.top - (anchorBox.bottom + 6));
    }, 'pre[data-tano-live-source]')).toBeLessThanOrEqual(1);
    await expect.poll(() => popup.evaluate(element => {
      const bounds = element.getBoundingClientRect();
      return Math.max(-bounds.left, bounds.right - innerWidth);
    })).toBeLessThanOrEqual(0);
  };
  await checkBelowSource();
  await page.screenshot({ path: testInfo.outputPath('mermaid-editing-preview.png') });
  await expect(source.locator('code')).toContainText('Save changes');
  await expect(preview).toContainText('Save changes');
  // Edit in the real contenteditable field without replacing the preview DOM.
  await source.locator('code').evaluate(element => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const offset = walker.currentNode.textContent.indexOf('Save changes');
      if (offset < 0) continue;
      const range = document.createRange();
      range.setStart(walker.currentNode, offset);
      range.setEnd(walker.currentNode, offset + 'Save changes'.length);
      window.getSelection().removeAllRanges();
      window.getSelection().addRange(range);
      break;
    }
  });
  await page.keyboard.type('Live update');
  await expect(preview).toContainText('Live update');
  await expect(preview.locator('svg')).toBeVisible();
  await prose.locator('p').filter({ hasText: '后续正文。' }).click();
  await expect(preview).toHaveCount(0);
  await expect(prose.locator('.tano-mermaid-preview svg')).toBeVisible();

  await page.getByRole('button', { name: /^(切换上下文：|空间与设置)/ }).click();
  await page.getByRole('menuitem', { name: '设置', exact: true }).click();
  const search = page.getByRole('searchbox');
  await search.fill('Mermaid');
  await page.locator('.settings-nav-setting-results button').filter({ hasText: '编辑时预览 Mermaid' }).click();
  const toggle = page.getByRole('switch', { name: '编辑时预览 Mermaid', exact: true });
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await page.screenshot({ path: testInfo.outputPath('mermaid-editing-setting.png') });
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  expect(await page.evaluate(() => localStorage.getItem('tano.preference.previewMermaidWhileEditing'))).toBe('false');
  expect(await page.evaluate(() => localStorage.getItem('tano.preference.previewMathWhileEditing'))).not.toBe('false');
  await page.reload();
  await page.getByRole('button', { name: /^(切换上下文：|空间与设置)/ }).click();
  await page.getByRole('menuitem', { name: '设置', exact: true }).click();
  await page.locator('.settings-nav button').filter({ hasText: /^编辑器$/ }).click();
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  await toggle.click();
  await page.getByRole('button', { name: '关闭设置', exact: true }).click();
  await prose.locator('.tano-mermaid-preview').click();
  await expect(preview.locator('svg')).toBeVisible();
  await page.setViewportSize({ width: 480, height: 800 });
  await checkBelowSource();
  await page.screenshot({ path: testInfo.outputPath('mermaid-editing-preview-narrow.png'), animations: 'disabled' });

  // Scroll both Mermaid and block formula previews to the bottom edge so they
  // overflow the viewport: they must stay anchored below their source instead
  // of flipping above or clamping inside the screen.
  await page.setViewportSize({ width: 1280, height: 520 });
  const filler = Array.from({ length: 18 }, (_, index) => `填充段落 ${index + 1}。`).join('\n\n');
  const tallMarkdown = `${filler}\n\n\`\`\`mermaid\nflowchart TD\n  A[Start] --> B[Step 1]\n  B --> C[Step 2]\n  C --> D[Step 3]\n  D --> E[Done]\n\`\`\`\n\n$$\n\\sum_{i=1}^{n} x_i^2 = \\frac{n(n+1)(2n+1)}{6}\n$$\n\n${filler}\n`;
  await page.evaluate(async content => {
    const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
    await store.create('预览固定底部验证.md', false, content);
  }, tallMarkdown);
  await expect(prose.locator('.tano-mermaid-preview svg')).toBeVisible();
  await prose.locator('.tano-mermaid-preview').click();
  await expect(preview.locator('svg')).toBeVisible();
  await page.evaluate(() => {
    const scroller = document.querySelector('.document-layout');
    const block = document.querySelector('pre[data-tano-live-source]');
    const rect = block.getBoundingClientRect();
    scroller.scrollTop += rect.bottom - (window.innerHeight - 40);
  });
  await checkBelowSource();
  expect(await preview.evaluate(element => element.getBoundingClientRect().bottom > window.innerHeight)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('mermaid-scrolled-bottom-clip.png'), animations: 'disabled' });

  await prose.locator('.math-block .math-preview').click();
  const mathSource = prose.locator('pre[data-source-kind="math_block"]');
  const mathPreview = mathSource.locator('.tano-live-math-preview');
  await expect(mathPreview).toBeVisible();
  await page.evaluate(() => {
    const scroller = document.querySelector('.document-layout');
    const block = document.querySelector('pre[data-source-kind="math_block"]');
    const rect = block.getBoundingClientRect();
    scroller.scrollTop += rect.bottom - (window.innerHeight - 20);
  });
  await checkBelowSource(mathSource, mathPreview);
  expect(await mathPreview.evaluate(element => element.getBoundingClientRect().bottom > window.innerHeight)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('math-scrolled-bottom-clip.png'), animations: 'disabled' });
  expect(errors).toEqual([]);
});
