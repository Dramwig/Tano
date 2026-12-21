// SPDX-License-Identifier: Apache-2.0
import { test, expect } from '@playwright/test';

test('workspace recommendations and file discovery require an explicit profile change', async ({ page }) => {
  const button = name => page.getByRole('button', { name, exact: true });
  const recommendation = page.locator('[data-discovery="recommendation"]');
  const resource = page.locator('[data-discovery="resource"]');
  await page.goto('http://127.0.0.1:43845/');
  await button('单个模块').click();
  await page.locator('.module').filter({ hasText: '文件工作区' }).locator('select').selectOption('on');
  await page.evaluate(() => {
    const files = {};
    let n = 0;
    for (const [path, content] of Object.entries({
      'hello.md': '# Demo', 'mail.eml': 'Subject: test', 'sample.table.json': '{}',
      '.tano/rules/recommended-modules.json': JSON.stringify({ modules: ['tano.plans', 'kanban'], reason: '<b>测试</b>' }),
    })) files[path] = { content, modified: Date.now(), id: 'abcde' + String(++n) };
    localStorage.setItem('tano.demo.markdown.zh-cn.v1', JSON.stringify({ files, folders: ['.tano', '.tano/rules'] }));
  });
  await button('预览并应用').click();
  await button('确认应用').click();
  await expect(recommendation).toContainText('<b>测试</b>');
  await expect(recommendation.locator('b')).toHaveCount(0);
  await button('忽略此版本').click();
  await page.getByText('mail.eml', { exact: true }).first().click();
  await expect(resource).toContainText('Agent'); // mail is desktop-only
  await resource.getByText('关闭').click();
  await page.getByText('sample', { exact: true }).first().click();
  await resource.getByText(/tano\.data-tables/).click();
  await button('取消').click();
  await expect(resource).toHaveCount(0);
  await page.reload();
  await page.getByText('sample', { exact: true }).first().click();
  await expect(resource).toContainText('tano.data-tables');
  await expect(recommendation).toHaveCount(0);
});
