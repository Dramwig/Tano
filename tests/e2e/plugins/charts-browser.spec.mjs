// SPDX-License-Identifier: Apache-2.0
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { test, expect } from '@playwright/test';

test.use({ locale: 'zh-CN' });

const origin = process.env.TANO_PLUGIN_TEST_URL ?? 'http://127.0.0.1:43845';
const artifactDir = resolve('artifacts/plugins/charts');

async function waitForWorkspace(page) {
  await page.waitForFunction(
    () => {
      const store = document
        .querySelector('#app[data-v-app], #app > [data-v-app]')
        ?.__vue_app__?.config.globalProperties.$pinia?._s.get('workspace');
      return Boolean(store?.workspace && store?.installedPluginWorkspace === store.workspace.id && store?.objects?.length >= 0 && typeof store?.createObject === 'function');
    },
    undefined,
    { timeout: 30000 },
  );
  // Wait for factory trusted modules (including tano.objects) to finish async boot
  await page.waitForTimeout(400);
}

test('charts factory module: 3 data sources, visual edit + Ctrl+Z, themes, readonly, AUTP check, and unload fallback', async ({
  page,
}) => {
  test.setTimeout(90000);
  await mkdir(artifactDir, { recursive: true });
  await page.setViewportSize({ width: 1360, height: 1100 });

  const pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(String(err)));

  await page.goto(origin);
  await waitForWorkspace(page);

  // 1. Verify charts is disabled by default in a fresh profile
  const initialStatus = await page.evaluate(() => {
    const store = document
      .querySelector('#app[data-v-app], #app > [data-v-app]')
      .__vue_app__.config.globalProperties.$pinia._s.get('workspace');
    return {
      installed: store.installedPlugins.some((p) => p.manifest.id === 'charts' && p.enabled),
      runtime: store.pluginRuntime.find((r) => r.id === 'charts')?.status ?? null,
    };
  });
  expect(initialStatus.installed).toBe(false);
  expect(initialStatus.runtime).toBeNull();

  // 2. Seed workspace objects for source.objects and enable factory charts module
  await page.evaluate(async () => {
    const store = document
      .querySelector('#app[data-v-app], #app > [data-v-app]')
      .__vue_app__.config.globalProperties.$pinia._s.get('workspace');

    await store.createObject({
      type: 'event',
      name: '需求评审',
      description: '',
      properties: { status: '已完成' },
      archived: false,
    });
    await store.createObject({
      type: 'event',
      name: '图表模块研发',
      description: '',
      properties: { status: '已完成' },
      archived: false,
    });
    await store.createObject({
      type: 'event',
      name: '浏览器验收',
      description: '',
      properties: { status: '进行中' },
      archived: false,
    });

    // Enable built-in factory sandboxed charts module
    await store.changePlugin({ id: 'charts', enabled: true, scope: 'user' }, store.workspace.id);
  });

  // Wait for charts plugin to reach running state
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const store = document
            .querySelector('#app[data-v-app], #app > [data-v-app]')
            .__vue_app__.config.globalProperties.$pinia._s.get('workspace');
          return store.pluginRuntime.find((r) => r.id === 'charts')?.status;
        }),
      { timeout: 20000 },
    )
    .toBe('running');

  // 3. Create a Markdown document with all 3 data sources + 1 syntax error block
  const demoDoc = `# 图表模块浏览器验收

## 季度营收

| 季度 | 收入 | 支出 |
| :--- | ---: | ---: |
| Q1 | 1,200 | 800 |
| Q2 | 1,850 | 950 |
| Q3 | — | 1,100 |
| Q4 | 2,400 | 1,250 |

\`\`\`chart
# 保留的顶部注释
type: bar # 保留的行内注释
title: 内联收支示例
labels: [一月, 二月, 三月]
series:
  - name: 收入
    data: [12, 19, 15]
options:
  stacked: false
  legend: bottom
\`\`\`

\`\`\`chart
type: line
title: 表格数据源示例
source:
  table: 季度营收
options:
  smooth: true
  legend: bottom
\`\`\`

\`\`\`chart
type: doughnut
title: 对象聚合示例
source:
  objects:
    type: event
    groupBy: status
    aggregate: count
options:
  legend: bottom
\`\`\`

\`\`\`chart
type: unknown_type
labels: [A, B]
series:
  - name: 错误示例
    data: [1, 2]
\`\`\`
`;

  await page.evaluate(async (content) => {
    const store = document
      .querySelector('#app[data-v-app], #app > [data-v-app]')
      .__vue_app__.config.globalProperties.$pinia._s.get('workspace');
    await store.create('charts-demo.md', false, content);
    const created = store.workspace.files.find((f) => f.path === 'charts-demo.md');
    if (created) await store.openFile(created);
  }, demoDoc);

  // Wait for all 4 chart code blocks to mount
  const codeBlocks = page.locator('.tano-plugin-code-block[data-language="chart"]');
  await expect(codeBlocks).toHaveCount(4, { timeout: 20000 });

  const innerFrame = (index) =>
    codeBlocks
      .nth(index)
      .frameLocator('iframe[title="插件界面隔离容器"]')
      .frameLocator('iframe[title="插件自定义界面"]');

  // Verify Block 0 (inline) actually painted non-blank pixels
  const block0 = innerFrame(0);
  await expect(block0.locator('.chart-title')).toHaveText('内联收支示例', { timeout: 15000 });
  await expect(block0.locator('canvas')).toBeVisible();
  await expect
    .poll(() =>
      block0.locator('canvas').evaluate((canvas) => {
        const ctx = canvas.getContext('2d');
        if (!ctx || !canvas.width || !canvas.height) return 0;
        const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        let painted = 0;
        for (let i = 0; i < pixels.length; i += 4) {
          if (pixels[i + 3] > 20) painted++;
        }
        return painted;
      }),
    )
    .toBeGreaterThan(500);

  // Verify Block 1 (source.table)
  const block1 = innerFrame(1);
  await expect(block1.locator('.chart-title')).toHaveText('表格数据源示例', { timeout: 15000 });
  await expect(block1.locator('.chart-badge')).toContainText('表格 · 季度营收', { timeout: 15000 });
  await expect(block1.locator('canvas')).toBeVisible();

  // Verify Block 2 (source.objects) — demo workspace may include built-in events + our 3 seeded events
  const block2 = innerFrame(2);
  await expect(block2.locator('.chart-title')).toHaveText('对象聚合示例', { timeout: 15000 });
  await expect(block2.locator('.chart-badge')).toHaveText(/对象 · [3-9]\d* 条/, { timeout: 15000 });
  await expect(block2.locator('canvas')).toBeVisible();

  // Verify Block 3 (syntax/schema error -> Chinese error + line number, no blank screen)
  const block3 = innerFrame(3);
  await expect(block3.getByRole('alert')).toContainText('第 1 行', { timeout: 15000 });
  await expect(block3.getByRole('alert')).toContainText('不支持的图表类型');

  // Screenshot 1: Light theme showing inline + table + objects + error blocks
  await page.screenshot({ path: resolve(artifactDir, 'light-three-sources.png'), fullPage: true });

  // 4. Visual edit + comment preservation + Ctrl+Z single-step undo
  await block0.locator('[data-autp-id="chart-edit-btn"]').click();
  await expect(block0.locator('[data-autp-id="chart-edit-form"]')).toBeVisible();
  await block0.locator('[data-autp-id="chart-field-type"]').selectOption('line');
  await block0.locator('[data-autp-id="chart-field-title"]').fill('编辑后折线图');
  await page.screenshot({ path: resolve(artifactDir, 'visual-edit-form.png') });
  await block0.locator('[data-autp-id="chart-save-btn"]').click();

  await expect(block0.locator('.chart-title')).toHaveText('编辑后折线图', { timeout: 10000 });

  // Verify YAML comments & key order preserved in document source
  const afterEditContent = await page.evaluate(() => {
    const store = document
      .querySelector('#app[data-v-app], #app > [data-v-app]')
      .__vue_app__.config.globalProperties.$pinia._s.get('workspace');
    return store.active?.content ?? '';
  });
  expect(afterEditContent).toContain('# 保留的顶部注释');
  expect(afterEditContent).toContain('# 保留的行内注释');
  expect(afterEditContent).toContain('type: line');
  expect(afterEditContent).toContain('title: 编辑后折线图');

  // Ctrl+Z undo in ProseMirror editor reverts back to original title & bar type
  await page.locator('.ProseMirror').first().evaluate((el) => el.focus());
  await page.keyboard.press('Control+z');
  await expect(block0.locator('.chart-title')).toHaveText('内联收支示例', { timeout: 10000 });
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const store = document
            .querySelector('#app[data-v-app], #app > [data-v-app]')
            .__vue_app__.config.globalProperties.$pinia._s.get('workspace');
          return store.active?.content ?? '';
        }),
      { timeout: 10000 },
    )
    .toContain('type: bar');

  // 5. Dark theme check — verify iframe theme switches live via tanoView.onTheme
  await page.evaluate(() => {
    document.documentElement.dataset.theme = 'dark';
    window.dispatchEvent(new Event('tano-theme-changed'));
  });
  await expect
    .poll(() => block0.locator(':root').getAttribute('data-theme'), { timeout: 10000 })
    .toBe('dark');
  await page.screenshot({ path: resolve(artifactDir, 'dark-theme.png'), fullPage: true });
  await page.evaluate(() => {
    document.documentElement.dataset.theme = 'light';
    window.dispatchEvent(new Event('tano-theme-changed'));
  });
  await expect
    .poll(() => block0.locator(':root').getAttribute('data-theme'), { timeout: 10000 })
    .toBe('light');

  // 6. AUTP visibility empirical check: does host DOM see data-autp-id inside opaque codeBlock iframe?
  const autpVisibility = await page.evaluate(() => {
    const hostCanSeeInnerControl = Boolean(document.querySelector('[data-autp-id="chart-edit-btn"]'));
    const hostSeesOuterWrapper = document.querySelectorAll('.tano-plugin-code-block[data-language="chart"]').length;
    return { hostCanSeeInnerControl, hostSeesOuterWrapper };
  });
  expect(autpVisibility.hostSeesOuterWrapper).toBe(4);
  expect(autpVisibility.hostCanSeeInnerControl).toBe(false);

  // 7. Read-only document check via real UI page lock: edit button hidden while chart still renders
  await page.evaluate(async (content) => {
    const store = document
      .querySelector('#app[data-v-app], #app > [data-v-app]')
      .__vue_app__.config.globalProperties.$pinia._s.get('workspace');
    await store.create('charts-readonly.md', false, content);
    const roFile = store.workspace.files.find((f) => f.path === 'charts-readonly.md');
    if (roFile) await store.openFile(roFile);
  }, `# 只读图表\n\n\`\`\`chart\ntype: pie\ntitle: 只读饼图\nlabels: [A, B, C]\nseries:\n  - name: 占比\n    data: [30, 50, 20]\n\`\`\`\n`);

  const roBlocks = page.locator('.tano-plugin-code-block[data-language="chart"]');
  await expect(roBlocks).toHaveCount(1, { timeout: 15000 });
  const roInner = roBlocks
    .first()
    .frameLocator('iframe[title="插件界面隔离容器"]')
    .frameLocator('iframe[title="插件自定义界面"]');
  await expect(roInner.locator('.chart-title')).toHaveText('只读饼图', { timeout: 15000 });
  await expect(roInner.locator('[data-autp-id="chart-edit-btn"]')).toBeVisible();

  // Lock page via document action menu -> readonly mode
  await page.getByRole('button', { name: '文档操作', exact: true }).click();
  await page.locator('.document-dropdown').getByText('锁定页面').click();
  // Re-open locked document so ProseMirror mounts with readonly=true
  await page.evaluate(async () => {
    const store = document
      .querySelector('#app[data-v-app], #app > [data-v-app]')
      .__vue_app__.config.globalProperties.$pinia._s.get('workspace');
    const demo = store.workspace.files.find((f) => f.path === 'charts-demo.md');
    const roFile = store.workspace.files.find((f) => f.path === 'charts-readonly.md');
    if (demo && roFile) {
      await store.openFile(demo);
      await store.openFile(roFile);
    }
  });
  await expect(roBlocks).toHaveCount(1, { timeout: 15000 });
  await expect(roInner.locator('.chart-title')).toHaveText('只读饼图', { timeout: 15000 });
  await expect(roInner.locator('[data-autp-id="chart-edit-btn"]')).toBeHidden({ timeout: 10000 });
  await expect(roInner.locator('[data-autp-id="chart-export-png-btn"]')).toBeVisible();
  await page.screenshot({ path: resolve(artifactDir, 'readonly-chart.png') });

  // 8. Unload degradation: disable charts -> plugin stops, renderer unregisters, and reopening falls back to plain code block with YAML preserved
  await page.evaluate(async () => {
    const store = document
      .querySelector('#app[data-v-app], #app > [data-v-app]')
      .__vue_app__.config.globalProperties.$pinia._s.get('workspace');
    await store.changePlugin({ id: 'charts', enabled: false, scope: 'user' }, store.workspace.id);
  });

  await expect
    .poll(() =>
      page.evaluate(() => {
        const store = document
          .querySelector('#app[data-v-app], #app > [data-v-app]')
          .__vue_app__.config.globalProperties.$pinia._s.get('workspace');
        return store.pluginCodeBlockRenderers.filter((r) => r.pluginId === 'charts').length;
      }),
    )
    .toBe(0);

  // Switch document to remount editor view without charts renderer
  await page.evaluate(async () => {
    const store = document
      .querySelector('#app[data-v-app], #app > [data-v-app]')
      .__vue_app__.config.globalProperties.$pinia._s.get('workspace');
    const demo = store.workspace.files.find((f) => f.path === 'charts-demo.md');
    const roFile = store.workspace.files.find((f) => f.path === 'charts-readonly.md');
    if (demo && roFile) {
      await store.openFile(demo);
      await store.openFile(roFile);
    }
  });

  await expect(page.locator('.tano-plugin-code-block[data-language="chart"]')).toHaveCount(0, { timeout: 15000 });
  const fallbackText = await page.locator('.ProseMirror').first().innerText();
  expect(fallbackText).toContain('type: pie');
  expect(fallbackText).toContain('title: 只读饼图');
  await page.screenshot({ path: resolve(artifactDir, 'unloaded-fallback.png') });

  // No uncaught page errors throughout entire acceptance run
  expect(pageErrors).toEqual([]);
});
