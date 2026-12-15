import { buildPlugin } from '../../../scripts/plugin/plugin-build.mjs';
import { test, expect } from '@playwright/test';

test.use({ locale: 'zh-CN' });

test('workspace search shows only the search bar until a query is entered', async ({ page }) => {
  await page.goto(process.env.TANO_NAV_TEST_URL || 'http://127.0.0.1:43845');
  await expect(page.locator('.ProseMirror').first()).toBeVisible();
  await page.getByRole('button', { name: '查找文档', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '找到那一页' });
  const input = dialog.getByRole('searchbox');
  const transparent = 'rgba(0, 0, 0, 0)';
  await expect(dialog).toHaveCSS('background-color', transparent);
  await expect(dialog).toHaveCSS('box-shadow', 'none');
  await expect(dialog).toHaveCSS('padding', '0px');
  await expect(input).toHaveCSS('background-color', transparent);
  await expect(dialog.locator('.search-results')).toHaveCount(0);
  await expect(input).toBeFocused();
  await input.press('Shift+Tab');
  await expect(dialog.getByRole('button', { name: '关闭搜索' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(input).toBeFocused();
  await input.fill('01-基础块与行内');
  const title = page.locator('strong').filter({ hasText: /^01-基础块与行内$/ });
  await dialog.getByRole('button').filter({ has: title }).press('Enter');
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('button', { name: '01-基础块与行内.md', exact: true })).toBeVisible();
});

async function selectContext(page, context) {
  await page.getByRole('button', { name: /^切换上下文：/ }).click();
  if (context === 'home') await page.locator('#workspace-menu').getByRole('button', { name: '主页', exact: true }).click();
  else await page.locator('#workspace-menu [data-workspace-entry-id]').first().click();
}

const viewTabs = page => page.getByRole('tablist', { name: '侧边栏视图', exact: true });
// Sidebar views are icon tabs; views beyond the row's capacity live in the trailing "more" menu.
async function selectView(page, name) {
  const tab = viewTabs(page).getByRole('tab', { name, exact: true });
  const overflow = viewTabs(page).locator('[role="tab"][aria-haspopup="menu"]');
  await expect(tab.or(overflow).first()).toBeVisible();
  if (await tab.count()) {
    if (await tab.getAttribute('aria-selected') !== 'true') await tab.click();
    return;
  }
  await overflow.click();
  await page.getByRole('menuitemradio', { name, exact: true }).click();
}
const selectedView = (page, name) => viewTabs(page).getByRole('tab', { name, exact: true, selected: true });

test('workspace browsing preserves content and assistant drafts across entry points', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(process.env.TANO_NAV_TEST_URL || 'http://127.0.0.1:43845');
  const editor = page.getByRole('textbox', { name: 'Markdown 文档编辑器', exact: true });
  await expect(editor).toBeVisible();
  await expect(page).toHaveURL(/\/p\//);
  const original = page.url();
  await selectView(page, '计划');
  await expect(editor).toBeVisible();
  expect(page.url()).toBe(original);
  await expect(page.getByRole('region', { name: '日历与来源', exact: true })
    .getByRole('button', { name: '当前工作区', exact: true })).toBeVisible();
  await selectContext(page, 'home');
  await page.locator('.sidebar-navigation').getByRole('button', { name: '计划', exact: true }).click();
  await expect(page.getByRole('region', { name: '日历与来源', exact: true })
    .getByRole('button', { name: '工作区', exact: true })).toBeVisible();
  await expect(editor).toBeVisible();
  expect(page.url()).toBe(original);
  await expect(page.locator('.sidebar-view-header')).toBeHidden();
  await selectContext(page, 'workspace');
  await selectView(page, '助手');
  await page.locator('.assistant-navigation-new').click();
  await page.locator('.assistant-panel .assistant-composer-input[contenteditable="true"]').fill('尚未发送的助手草稿');
  await selectView(page, '文件');
  await page.locator('.tree-row[title^="01-"]').click();
  await expect(editor).toBeVisible();
  await selectView(page, '助手');
  await page.locator('.assistant-navigation-session').first().click();
  await expect(page.locator('.assistant-panel .assistant-composer-input[contenteditable="true"]')).toHaveText('尚未发送的助手草稿');
  expect(errors).toEqual([]);
});

test('mobile assistant can reopen navigation and return to a document', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(process.env.TANO_NAV_TEST_URL || 'http://127.0.0.1:43845');
  await page.getByRole('group', { name: '文档导航', exact: true }).getByRole('button', { name: '展开侧栏', exact: true }).click();
  await selectView(page, '助手');
  await page.locator('.assistant-navigation-new').click();
  await expect(page.locator('.assistant-panel .assistant-composer-input[contenteditable="true"]')).toBeVisible();
  await expect(page.getByRole('dialog', { name: '工作区侧栏', exact: true })).toBeHidden();
  await page.getByRole('button', { name: '展开侧栏', exact: true }).click();
  await selectView(page, '文件');
  await page.locator('.tree-row[title^="01-"]').click();
  await expect(page.getByRole('textbox', { name: 'Markdown 文档编辑器', exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});


test('module navigation keeps the main content until a sidebar item is opened', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(process.env.TANO_NAV_TEST_URL || 'http://127.0.0.1:43845');
  const nav = page.locator('.sidebar-navigation');
  const editor = page.getByRole('textbox', { name: 'Markdown 文档编辑器', exact: true });
  await expect(editor).toBeVisible();
  await expect(page).toHaveURL(/\/p\//);
  const original = page.url();
  const messages = nav.getByRole('button', { name: '消息', exact: true });
  if (await messages.count()) {
    await messages.click();
    await expect(page.locator('.chat-sidebar')).toBeVisible();
    await expect(editor).toBeVisible();
    expect(page.url()).toBe(original);
  }
  await selectContext(page, 'home');
  await nav.getByRole('button', { name: '计划', exact: true }).click();
  await expect(editor).toBeVisible();
  expect(page.url()).toBe(original);
  await page.locator('#sidebar-plan-panel .sidebar-calendar-day').first().click();
  const calendar = page.locator('.calendar-view');
  await expect(calendar).toBeVisible();
  const content = await calendar.textContent();
  const calendarUrl = page.url();
  await selectContext(page, 'workspace');
  await selectView(page, '计划');
  await expect(calendar).toBeVisible();
  await expect(calendar).toHaveText(content);
  if (await messages.count()) {
    await selectContext(page, 'home');
    await messages.click();
    await expect(calendar).toBeVisible();
    await expect(calendar).toHaveText(content);
  }
  expect(page.url()).toBe(calendarUrl);
  // Logged-out previews have no account conversations to open.
  if (await page.locator('.chat-list-item').count()) {
    await page.locator('.chat-list-item').first().click();
    await expect(calendar).toBeHidden();
    const chatUrl = page.url();
    await selectContext(page, 'workspace');
    expect(page.url()).toBe(chatUrl);
    await expect(calendar).toBeHidden();
  }
  expect(errors).toEqual([]);
});

test('legacy plugin navigation opens the merged sidebar', async ({ page }) => {
  await page.goto(process.env.TANO_NAV_TEST_URL || 'http://127.0.0.1:43845');
  await expect(page.locator('.ProseMirror').first()).toBeVisible();
  await expect(page.locator('.sidebar-view-header')).toBeVisible();
  const workspaceId = await page.evaluate(() => {
    const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
    return store.workspace.id;
  });
  await page.addInitScript(id => {
    if (window.top !== window) return;
    localStorage.setItem('tano.preference.navigationContext', JSON.stringify({ version: 1, context: 'workspace', workspaces: { [id]: { module: 'workspace', view: 'plugins' } } }));
  }, workspaceId);
  await page.reload();
  await expect(selectedView(page, '插件')).toBeVisible();
  const sidebar = page.getByRole('region', { name: '插件', exact: true });
  await expect(sidebar.getByRole('searchbox', { name: '搜索插件' })).toBeVisible();
  const header = await page.locator('.sidebar-view-header').boundingBox();
  const search = await sidebar.getByRole('searchbox', { name: '搜索插件' }).boundingBox();
  expect(search.y).toBeGreaterThanOrEqual(header.y + header.height);
  await expect(sidebar.locator('.group').filter({ hasText: '已安装' })).toBeVisible();
  await expect(sidebar.getByRole('button', { name: '管理插件', exact: true })).toHaveCount(0);
  await sidebar.getByLabel('更多操作', { exact: true }).click();
  const menuRadius = await page.evaluate(() => document.documentElement.hasAttribute('data-shape-theme') ? getComputedStyle(document.documentElement).getPropertyValue('--radius-card').trim() : '8px');
  await expect(sidebar.locator('details[open] .dropdown')).toHaveCSS('border-radius', menuRadius);
  await expect(sidebar.locator('.outline-search')).toHaveCSS('border-radius', '8px');
  await expect(sidebar.locator('details[open] .dropdown')).toHaveCSS('opacity', '1');
  await page.screenshot({ path: test.info().outputPath('plugin-explorer-controls.png') });
  await sidebar.getByRole('button', { name: '打开市场…', exact: true }).click();
  await expect(page.locator('.plugin-center:not(.plugin-center-sidebar)')).toBeVisible();
  await expect(viewTabs(page).getByRole('tab', { name: '插件', exact: true })).toHaveCount(1);
  await expect(viewTabs(page).getByRole('tab')).toHaveCount(4);

});

test('file-backed data table creation is available without legacy database entry points', async ({ page }) => {
  await page.goto(process.env.TANO_NAV_TEST_URL || 'http://127.0.0.1:43845');
  await expect(page.locator('.ProseMirror').first()).toBeVisible();
  await expect(viewTabs(page).getByRole('tab', { name: '数据库与视图', exact: true })).toHaveCount(0);
  await page.getByRole('treeitem', { name: '示例项目', exact: true }).click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: '在此新建数据表', exact: true })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: /数据库视图/ })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.keyboard.press('ControlOrMeta+Shift+P');
  const palette = page.getByRole('dialog', { name: '命令中心', exact: true });
  await expect(palette).toBeVisible();
  await palette.getByRole('combobox', { name: '搜索命令' }).fill('新建数据表');
  await expect(palette.getByRole('option', { name: /新建数据表/ })).toBeVisible();
  for (const query of ['新建配件选择表', '打开视图：']) {
    await palette.getByRole('combobox', { name: '搜索命令' }).fill(query);
    await expect(palette.getByRole('option')).toHaveCount(0);
  }
});

test('existing table files still open from the file tree', async ({ page }) => {
  await page.goto(process.env.TANO_NAV_TEST_URL || 'http://127.0.0.1:43845');
  await expect(page.locator('.tree-row').first()).toBeVisible();
  const id = await page.evaluate(async () => {
    const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
    const id = await store.createDataTable();
    const markdownFile = store.workspace.files.find(file => file.path.endsWith('.md'));
    await store.openFile(markdownFile);
    return id;
  });
  await page.locator(`[data-entry-id="${id}"]`).click();
  await expect(page.getByRole('region', { name: '数据表工作区', exact: true })).toBeVisible();
});

test('plugin explorer opens detail pages and restores independent sidebar views', async ({ page }) => {
 test.setTimeout(90000);
 await page.addInitScript(() => {
   if (window.top === window) localStorage.setItem('tano.preference.developerMode', 'true');
 });
 await page.goto(process.env.TANO_NAV_TEST_URL || 'http://127.0.0.1:43845');
 await selectView(page, '插件');
 const explorer = page.locator('.plugin-explorer');
 await expect(explorer.getByRole('button', { name: /^已安装 \d+$/, exact: true })).toBeVisible();
 await expect(explorer.locator('nav')).toHaveCount(0);
 await explorer.locator('.main').first().click();
 await expect(page.locator('.plugin-detail-page')).toContainText('系统插件');
 await expect(page).toHaveURL(/plugin/);
 await page.goBack(); await expect(page.locator('.plugin-detail-page')).toHaveCount(0);
 await page.goForward(); await expect(page.locator('.plugin-detail-page')).toContainText('系统插件');
 await page.reload();
 await expect(page.locator('.plugin-detail-page')).toContainText('系统插件');
 await explorer.getByLabel('更多操作', { exact:true }).click();
 await explorer.getByRole('button', { name:'导入插件…', exact:true }).click();
 // Import a distinct workspace package so the factory kanban cannot satisfy this test.
 const { pkg } = await buildPlugin('examples/plugins/kanban');
 const fixtureId = 'fixture-kanban';
 pkg.manifest.id = fixtureId;
 pkg.manifest.name = '导航测试看板';
 await page.getByRole('textbox', { name:'插件 JSON 清单' }).fill(JSON.stringify(pkg));
 await page.getByRole('button', { name:'检查清单', exact:true }).click();
 await page.getByRole('button', { name:'安装此插件', exact:true }).click();
 await explorer.getByRole('button', { name:/^导航测试看板 / }).click();
 await page.locator('.plugin-detail-page').getByRole('button', { name:'权限', exact:true }).click();
 const installation = () => page.evaluate(id => {
   const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
   const plugin = store.installedPlugins.find(item => item.manifest.id === id);
   return { scope: plugin.scope, authorized: plugin.authorized };
 }, fixtureId);
 expect(await installation()).toEqual({ scope: 'workspace', authorized: false });
 await page.getByRole('button', { name:'授权此版本运行', exact:true }).click();
 await expect.poll(installation).toEqual({ scope: 'workspace', authorized: true });
 await selectView(page, '任务看板');
 await expect(page.getByRole('region', { name:'导航测试看板 · 任务看板', exact:true })).toBeVisible();
 await page.reload();
 await expect(selectedView(page, '任务看板')).toBeVisible();
 await page.evaluate(async () => { const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace'); await store.updateWorkspaceSettings(store.workspace.id, { key:'showPlugins', value:false, previous:true }); });
 await expect(viewTabs(page).getByRole('tab', { name:'插件', exact:true })).toHaveCount(0);
 await expect(viewTabs(page).getByRole('tab', { name:'任务看板', exact:true })).toBeVisible();
 await page.evaluate(async id => {
 const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
 await store.changePlugin({ uninstall: id }, store.workspace.id);
 }, fixtureId);
 await expect(selectedView(page, '文件')).toBeVisible();
 await expect(page.locator('.plugin-detail-page')).toHaveCount(0);
});
