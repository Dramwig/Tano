import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { useLegacySettingsPanel } from './legacy-settings-fixture.mjs';

const auxiliaryModule = '/@fs/' + fileURLToPath(
  new URL('../../../packages/workbench/src/windows/aux-window.ts', import.meta.url),
).replaceAll('\\', '/');

async function openWithDesktopSettings(page) {
  await useLegacySettingsPanel(page);
  await page.addInitScript(() => {
    if (window.top === window) localStorage.setItem('tano.preference.locale', 'zh-CN');
  });
  await page.route('**/packages/workbench/src/shell/use-workbench.ts*', async route => {
    const response = await route.fetch();
    const source = await response.text();
    const body = source.replace('const tabsEnabled = native && !mobile;', 'const tabsEnabled = true;');
    if (source === body) throw new Error('Settings fixture could not enable desktop tabs');
    await route.fulfill({ response, body });
  });
  // Exercise settings detachment without starting a native filesystem adapter.
  await page.route(/\/(?:use-workbench-settings\.ts|WorkbenchSettings\.vue)(?:\?|$)/, async route => {
    const response = await route.fetch();
    const source = await response.text();
    const body = source.replace(/import \{ native \} from ["'][^"']+["'];/, 'const native = true;');
    if (source === body) throw new Error('Settings fixture could not emulate desktop detachment');
    await route.fulfill({ response, body });
  });
  await page.goto('http://127.0.0.1:43845');
  await expect(page.locator('.ProseMirror').first()).toBeVisible();
  await page.evaluate(() => {
    let component = document.querySelector('.workspace-layout').__vueParentComponent;
    while (component && !component.type.__file?.endsWith('/App.vue')) component = component.parent;
    window.__settingsWorkbench = component.setupState.shell;
  });
}

for (const owner of ['main', 'auxiliary']) test(`settings float in the current window until explicitly detached (${owner})`, async ({ page }) => {
  await openWithDesktopSettings(page);
  await page.evaluate(() => {
    const workbench = window.__settingsWorkbench;
    window.__settingsOpens = [];
    workbench.auxiliaryWindows.open = async (...args) => {
      window.__settingsOpens.push(args);
      return { context: workbench.activeWindow };
    };
  });
  let target = page;
  if (owner === 'auxiliary') {
    const popup = page.waitForEvent('popup');
    await page.evaluate(async module => {
      const { openAuxWindow } = await import(module);
      const child = openAuxWindow({ name: 'settings-owner', kind: 'tab', title: 'Settings owner', width: 1100, height: 760 });
      await child.stylesReady;
      window.__settingsWorkbench.activeWindow = {
        id: 'settings-owner', label: 'aux-settings-owner', window: child.window,
        document: child.document, overlays: child.mount, native: undefined,
      };
    }, auxiliaryModule);
    target = await popup;
    await target.setViewportSize({ width: 1100, height: 760 });
  }
  await page.evaluate(() => window.__settingsWorkbench.openSettings('appearance'));
  const dialog = target.locator('.settings-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveAttribute('aria-modal', 'true');
  await expect(target.locator('.settings-windowed')).toHaveCount(0);
  expect(await page.evaluate(() => window.__settingsOpens)).toEqual([]);
  if (owner === 'auxiliary') await expect(page.locator('.settings-dialog')).toHaveCount(0);
  await target.getByRole('button', { name: '在新窗口打开', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(await page.evaluate(() => window.__settingsOpens)).toEqual([['settings', 'settings', '设置 — Tano / 同页']]);
  if (owner === 'auxiliary') await target.close();
});

for (const { scenario, withWorkspace, width } of [
  { scenario: 'with a workspace open', withWorkspace: true, width: 1280 },
  { scenario: 'without a workspace', withWorkspace: false, width: 1280 },
  { scenario: 'in a narrow window without a workspace', withWorkspace: false, width: 680 },
]) test(`Home settings open as a desktop tab ${scenario}`, async ({ page }) => {
  await openWithDesktopSettings(page);
  await expect(page.locator('.ProseMirror').first()).toBeVisible();
  await page.evaluate(async withWorkspace => {
    const workbench = window.__settingsWorkbench;
    if (withWorkspace) workbench.selectContext('home');
    else if (!(await workbench.store.leaveWorkspace())) throw new Error('Could not leave the demo workspace');
  }, withWorkspace);
  await page.setViewportSize({ width, height: 820 });
  if (width < 700) await page.locator('.main-column').getByRole('button', { name: '展开侧栏', exact: true }).click();

  const openSettings = async () => {
    await page.getByRole('button', { name: '切换上下文：主页', exact: true }).click();
    await page.getByRole('button', { name: '设置', exact: true }).click();
  };
  await openSettings();
  const dialog = page.getByRole('dialog');
  await dialog.locator('[data-settings-nav="editor"]').click();
  await dialog.getByRole('button', { name: '作为标签页打开', exact: true }).click();

  const tab = page.getByRole('tab', { name: '设置', exact: true });
  const settings = page.locator('.settings-tabbed');
  await expect(dialog).toHaveCount(0);
  await expect(tab).toHaveAttribute('aria-selected', 'true');
  await expect(settings.getByRole('heading', { name: '编辑器', exact: true }).first()).toBeVisible();
  await expect(settings.locator('[data-settings-nav="editor"]')).toHaveAttribute('aria-current', 'page');
  await expect(settings.locator('[data-settings-group="workspace"]')).toHaveCount(0);
  await settings.locator('[data-settings-nav="general"]').click();
  const device = settings.locator('[data-settings-key="general.locale"] .settings-scope-badge');
  await expect(device).toHaveText('本设备');
  await expect(device).toHaveAttribute('title', '仅保存在这台设备，不随账号或工作区同步');
  if (withWorkspace) {
    await page.locator('.desktop-tab-switch').getByText(/00-从这里开始/).click();
    await openSettings();
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    await expect(dialog).toHaveCount(0);
  }
  await tab.hover();
  await page.getByRole('button', { name: '关闭 设置', exact: true }).click();
  await expect(tab).toHaveCount(0);
  if (withWorkspace) await expect(page.locator('.ProseMirror').first()).toBeVisible();
});
