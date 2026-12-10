// SPDX-License-Identifier: Apache-2.0
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';

const base = 'http://127.0.0.1:43845';
const asVite = relative => '/@fs/' + fileURLToPath(new URL(relative, import.meta.url)).replaceAll('\\', '/');
const runtimeModule = asVite('../../../packages/workbench/src/runtime.ts');
const cloudFixture = asVite('./cloud-contributions-fixture.ts');

async function exposeShell(page, root = '#app') {
  await page.waitForFunction(root => !!document.querySelector(root + ' .workspace-layout'), root);
  await page.evaluate(root => {
    let component = document.querySelector(root + ' .workspace-layout').__vueParentComponent;
    while (component && !component.type.__file?.endsWith('/App.vue')) component = component.parent;
    if (!component?.setupState.shell) throw new Error('Workbench shell is unavailable');
    window.factoryTestShell = component.setupState.shell;
    window.factoryTestPinia = component.appContext.config.globalProperties.$pinia;
  }, root);
}

const editor = page => page.getByRole('textbox', { name: 'Markdown 文档编辑器', exact: true })
  .and(page.locator('[contenteditable="true"]')).first();

test('browser regression boots the kernel workbench path', { tag: '@dev' }, async ({ page }) => {
  await page.goto(base);
  await expect(editor(page)).toBeVisible({ timeout: 15_000 });
  await exposeShell(page);
  const mode = await page.evaluate(async runtimeModule => {
    const { useWorkbenchRuntime } = await import(runtimeModule);
    return useWorkbenchRuntime(window.factoryTestPinia).contributionLoading;
  }, runtimeModule);
  expect(mode).toBe('kernel');
  await expect.poll(() => page.evaluate(() => !!window.__TANO_FACTORY_MODULES__)).toBe(true);
});

async function inspectTree(page, nodeId) {
  return page.evaluate(async ({ runtimeModule, nodeId }) => {
    const { resolveWorkbenchUiTreeHost } = await import(runtimeModule);
    return resolveWorkbenchUiTreeHost(window.factoryTestPinia).inspect({
      nodeId, depth: 8, format: 'json',
    });
  }, { runtimeModule, nodeId });
}

const modules = [
  { id: 'graph', command: 'workbench.graph', pane: '.relation-graph' },
  { id: 'plans', command: 'workbench.calendar', pane: '.calendar-view' },
  { id: 'data-tables', command: 'workbench.table', pane: '.data-grid' },
  { id: 'plugins', command: 'workbench.plugins', pane: '.plugins-tab-page' },
  { id: 'assistant', command: 'workbench.assistant', pane: '.assistant-page-placeholder, .assistant-panel-fullscreen' },
  { id: 'editor.markdown', command: null, pane: '[contenteditable="true"].tiptap, .document-editor [contenteditable="true"]' },
];

for (const { id, command, pane } of modules) {
  test('factory contributions withdraw and restore ' + id, { tag: '@dev' }, async ({ page }) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', entry => { if (entry.type() === 'error') errors.push(entry.text()); });
    await page.goto(base);
    await expect(editor(page)).toBeVisible({ timeout: 15_000 });
    await exposeShell(page);
    const tabId = await page.evaluate(async ({ id, command }) => {
      const shell = window.factoryTestShell;
      if (command && !shell.workbenchCommands.some(item => item.id === command))
        throw new Error('Factory command is unavailable: ' + command);
      switch (id) {
        case 'graph': await shell.store.openGraphTab(); break;
        case 'plans': shell.store.openCalendarTab(); break;
        case 'data-tables': await shell.store.createDataTable(); break;
        case 'plugins': await shell.store.openPluginsTab({ section: 'featured' }); break;
        case 'assistant': shell.store.openViewTab('view:assistant'); break;
      }
      return shell.store.activeId;
    }, { id, command });
    if (id === 'editor.markdown') {
      await editor(page).press('End');
      await page.keyboard.insertText(' P4 saved before unload');
    } else {
      await expect(page.locator(pane).first()).toBeVisible();
    }
    if (id === 'graph') {
      const snapshot = await inspectTree(page, 'sidebar:btn:graph');
      expect(JSON.stringify(snapshot)).toContain('关系图谱');
    }

    await page.evaluate(id => window.__TANO_FACTORY_MODULES__.unload('tano.' + id), id);
    if (command) {
      expect(await page.evaluate(command => window.factoryTestShell.workbenchCommands.some(item => item.id === command), command)).toBe(false);
    }
    test.fail(id === 'assistant', 'Withdrawing the developer factory assistant closes its tab and removes the restore placeholder');
    await expect(page.locator('[data-disabled-contribution="' + id + '"]')).toBeVisible();
    expect(await page.evaluate(() => window.factoryTestShell.store.activeId)).toBe(tabId);
    if (id === 'graph') {
      await expect(page.getByRole('button', { name: '打开关系图谱', exact: true })).toHaveCount(0);
      await expect(inspectTree(page, 'sidebar:btn:graph')).rejects.toThrow(/未找到/);
    }
    if (id === 'editor.markdown') {
      const saved = await page.evaluate(async runtimeModule => {
        const { useWorkbenchRuntime } = await import(runtimeModule);
        const doc = window.factoryTestShell.store.active;
        const snapshot = await useWorkbenchRuntime(window.factoryTestPinia).adapter.read(doc.path);
        return { saved: snapshot.content, expected: doc.content };
      }, runtimeModule);
      expect(saved.saved).toContain('P4 saved before unload');
      expect(saved.saved).toBe(saved.expected);
    }

    await page.locator('[data-disabled-contribution="' + id + '"]')
      .getByRole('button', { name: '重新启用' }).click();
    await expect(page.locator('[data-disabled-contribution="' + id + '"]')).toHaveCount(0);
    if (id === 'editor.markdown') await expect(editor(page)).toBeVisible();
    else if (id !== 'assistant') await expect(page.locator(pane).first()).toBeVisible();
    expect(await page.evaluate(() => window.factoryTestShell.store.activeId)).toBe(tabId);
    if (command) {
      expect(await page.evaluate(command => window.factoryTestShell.workbenchCommands.some(item => item.id === command), command)).toBe(true);
    }
    expect(errors).toEqual([]);
  });
}

for (const throughKernel of [false, true]) {
  test('CloudExtension v1 renders views, regions, settings and commands through ' + (throughKernel ? 'kernel' : 'static bootstrap'), async ({ page }) => {
    await page.route(base + '/fixture-cloud', route => route.fulfill({
      contentType: 'text/html',
      body: '<main id="fixture-cloud"></main><script type="module">import { mountCloudContributions } from '
        + JSON.stringify(cloudFixture) + '; mountCloudContributions(document.querySelector("#fixture-cloud"), '
        + JSON.stringify(throughKernel) + ');</script><link rel="stylesheet" href="'
        + asVite('../../../packages/workbench/src/styles.css') + '">',
    }));
    await page.goto(base + '/fixture-cloud');
    await exposeShell(page, '#fixture-cloud');
    await expect(page.locator('[data-fixture="region"]')).toBeVisible();
    await page.evaluate(() => {
      const shell = window.factoryTestShell;
      shell.store.openViewTab('view:p4-fixture');
      const command = shell.workbenchCommands.find(item => item.id === 'cloud.p4-example');
      if (!command) throw new Error('Cloud command is missing');
      command.run();
    });
    await expect(page.locator('[data-fixture="view"]')).toBeVisible();
    await expect(page.locator('#fixture-cloud')).toHaveAttribute('data-fixture-command', 'ran');
    await page.evaluate(() => window.factoryTestShell.openSettings('p4-fixture-settings'));
    await expect(page.locator('[data-fixture="settings"]')).toBeVisible();
  });
}
