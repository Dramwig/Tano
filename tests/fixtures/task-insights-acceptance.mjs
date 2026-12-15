import { captureThemes, inspectPlugin, reloadBuiltin, toggleBuiltin } from './factory-plugin.mjs';
export function selectWorkspaceSidebarTab(page, name) {
  return page.getByRole('tablist', { name: '侧边栏视图', exact: true })
    .getByRole('tab', { name, exact: true }).click();
}

export async function openPluginCenter(page) {
  await selectWorkspaceSidebarTab(page, '插件');
  const sidebar = page.getByRole('region', { name: '插件', exact: true });
  await sidebar.getByLabel('更多操作', { exact: true }).click();
  await sidebar.getByRole('button', { name: '打开市场…', exact: true }).click();
}

export async function openPluginImport(page) {
  const center = page.locator('.plugin-center:not(.plugin-center-sidebar)');
  const developer = center.getByRole('button', { name: '开发者', exact: true });
  const enable = center.getByRole('button', { name: '开启开发者模式以导入或开发插件', exact: true });
  await developer.or(enable).waitFor({ state: 'visible' });
  if (await enable.isVisible()) await enable.click();
  else await developer.click();
  await center.getByRole('button', { name: '导入插件', exact: true }).click();
}

/** Reused unchanged by the browser demo and the production WebView2/native adapter. */
export async function acceptTaskInsights(page, expect, screenshotPath, browser = false) {
  await page.evaluate(async () => {
    const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
    for (let i = 0; i < 111; i++) await store.createObject({ type: 'event', name: `统计验收 ${String(i).padStart(3, '0')}`, description: '', archived: i >= 108,
      properties: { checkable: true, completed: i % 3 === 2, kanbanLane: i % 3 === 1 ? 'doing' : 'todo' } });
    await store.createObject({ type: 'event', name: '统计验收 普通事件', description: '', archived: false, properties: { checkable: false } });
  });
  await toggleBuiltin(page, expect, 'charts', true);
  await toggleBuiltin(page, expect, 'task-insights', true);
  await page.evaluate(() => document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace').openPluginView('task-insights', 'dashboard'));
  const surface = page.getByRole('region', { name: '任务统计 · 任务统计', exact: true });
  const ui = surface.frameLocator('iframe[title="插件界面隔离容器"]').frameLocator('iframe[title="插件自定义界面"]');
  await expect(ui.getByRole('heading', { name: '任务统计', exact: true })).toHaveCSS('font-size', '28px');
  await ui.getByRole('textbox', { name: '搜索任务', exact: true }).fill('统计验收');
  await ui.getByRole('button', { name: '应用筛选', exact: true }).click();
  await expect(ui.getByRole('status')).toHaveText('已统计 108 项任务，匹配 108 项', { timeout: 15000 });
  await expect(ui.getByRole('img')).toHaveAttribute('alt', '任务状态分布：待办 36 项，进行中 36 项，已完成 36 项');
  await expect(ui.getByRole('row')).toHaveCount(61); // Header plus 20 previews for each state.
  await expect.poll(() => ui.getByRole('img').evaluate(image => image.naturalWidth)).toBeGreaterThan(0);
  await ui.getByRole('button', { name: /^进行中/ }).click();
  await expect(ui.getByRole('button', { name: /^进行中\s*36$/ })).toHaveAttribute('aria-pressed', 'true');
  await expect(ui.getByRole('row')).toHaveCount(21);
  await ui.getByRole('button', { name: /^已完成\s*36$/ }).focus();
  await page.keyboard.press('Enter');
  await expect(ui.getByRole('button', { name: /^已完成\s*36$/ })).toHaveAttribute('aria-pressed', 'true');
  await page.evaluate(async () => {
    const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
    const record = store.objects.find(row => row.object.name === '统计验收 000');
    await store.updateObject(record, { ...record.object, properties: { ...record.object.properties, completed: true } }, store.workspace.id);
    await store.createObject({ type: 'event', name: '统计验收 新任务', description: '', archived: false, properties: { checkable: true, completed: false } });
  });
  await expect(ui.getByRole('status')).toHaveText('已统计 109 项任务，匹配 109 项', { timeout: 15000 });
  await expect(ui.getByRole('img')).toHaveAttribute('alt', '任务状态分布：待办 36 项，进行中 36 项，已完成 37 项');
  await ui.getByRole('checkbox', { name: '包含归档任务' }).check();
  await ui.getByRole('button', { name: '应用筛选', exact: true }).click();
  await expect(ui.getByRole('status')).toHaveText('已统计 112 项任务，匹配 112 项');
  await ui.getByRole('button', { name: '显示全部状态', exact: true }).click();
  await ui.locator('main').evaluate(node => node.ownerDocument.defaultView.scrollTo(0, 0));
  await page.screenshot({ path: screenshotPath, fullPage: true });
  if (browser) {
    await inspectPlugin(page, expect, '任务统计摘要');
    await captureThemes(page, 'task-insights', async () => {
      await expect(ui.getByRole('status')).toContainText('已统计 112');
      await expect.poll(() => ui.getByRole('img').evaluate(img => img.naturalWidth)).toBeGreaterThan(0);
    });
  }
  const previousFrame = await (await ui.locator('main').elementHandle()).ownerFrame();
  await page.evaluate(() => document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace').close('plugin:task-insights:dashboard'));
  await expect.poll(() => previousFrame.isDetached()).toBe(true);
  await page.evaluate(() => document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace').openPluginView('task-insights', 'dashboard'));
  await expect(ui.getByRole('status')).toHaveText('已统计 112 项任务，匹配 112 项');
  await expect(ui.getByRole('textbox', { name: '搜索任务', exact: true })).toHaveValue('统计验收');
  await expect(ui.getByRole('checkbox', { name: '包含归档任务' })).toBeChecked();
  await ui.getByRole('textbox', { name: '搜索任务', exact: true }).fill('没有匹配的任务');
  await ui.getByRole('button', { name: '应用筛选', exact: true }).click();
  await expect(ui.getByText('没有符合条件的任务。', { exact: true })).toBeVisible();
  await expect(ui.getByRole('img')).toHaveAttribute('alt', '任务状态分布：待办 0 项，进行中 0 项，已完成 0 项');
  const runtime = await page.evaluate(() => document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace').pluginRuntime.find(row => row.id === 'task-insights'));
  expect(runtime.status).toBe('running');
  expect(runtime.logs.filter(row => row.level === 'error')).toEqual([]);
  await toggleBuiltin(page, expect, 'charts', false);
  await reloadBuiltin(page, expect, 'task-insights');
  await page.evaluate(() => document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace').openPluginView('task-insights', 'dashboard'));
  await expect(ui.getByRole('status')).toContainText('已统计');
  await expect(ui.getByRole('img')).toHaveCount(0);
  await toggleBuiltin(page, expect, 'task-insights', false);
}
