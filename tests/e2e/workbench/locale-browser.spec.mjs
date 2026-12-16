import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { useLegacySettingsPanel } from './legacy-settings-fixture.mjs';
const read = path => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const uiText = (locale, key) => locale === 'zh-CN' ? key : read(`../../../packages/workbench/src/i18n/locales/${locale}.json`)[key];

for (const locale of ['zh-CN', 'en-US', 'zh-TW', 'ja-JP', 'es-ES', 'de-DE']) test(`uses localized starter prompts with ${locale} UI and responses while preserving the document`, async ({ page }, testInfo) => {
  const copy = read(`../../../packages/protocol/src/domain/locales/${locale}.json`);
  await page.addInitScript(value => localStorage.setItem('tano.preference.locale', value), locale);
  await page.goto('http://127.0.0.1:43845');
  const editor = page.locator('.ProseMirror').first();
  await editor.waitFor();
  const original = await editor.innerText();
  await page.locator('.assistant-launcher').first().click();
  const panel = page.locator('.assistant-panel');
  const composer = panel.locator('.assistant-composer-input[contenteditable="true"]');
  const prompt = () => composer.evaluate(element => {
    const copy = element.cloneNode(true);
    copy.querySelectorAll('.assistant-inline-reference').forEach(reference => reference.remove());
    return copy.textContent.replaceAll('\u200b', '').trim();
  });
  await expect(panel.locator('.assistant-starter')).toHaveCount(4);
  const translate = panel.getByRole('button', { name: copy.starters.translate, exact: true });
  await translate.click();
  const translationPrompt = uiText(locale, '请结合这篇笔记的内容与对话上下文，将其翻译为合适的目标语言，并保留原有的 Markdown 格式。');
  await expect.poll(prompt).toBe(translationPrompt);
  await expect(composer).toBeFocused();
  await expect(translate).not.toHaveAttribute('aria-haspopup');
  await expect(translate.locator('svg')).toHaveCount(1);
  await expect(panel.locator('.assistant-popover')).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath(`translation-starter-${locale}.png`) });
  await translate.click();
  await expect.poll(prompt).toBe(translationPrompt);
  await expect(composer.locator('.assistant-inline-reference')).toHaveCount(1);
  await panel.getByRole('button', { name: copy.starters.summary, exact: true }).click();
  await expect.poll(prompt).toBe(uiText(locale, '请总结这篇笔记，提炼核心观点与重点。'));
  await expect(composer.locator('.assistant-inline-reference')).toHaveCount(1);
  await panel.getByRole('button', { name: uiText(locale, '添加内容'), exact: true }).click();
  const cite = panel.getByRole('button', { name: uiText(locale, '引用资料'), exact: true });
  await expect(panel.getByRole('button', { name: uiText(locale, '引用当前笔记'), exact: true })).toHaveCount(0);
  await expect(composer.locator('.assistant-inline-reference')).toHaveCount(0);
  await cite.click();
  await page.keyboard.press('Enter');
  await expect(composer.locator('.assistant-inline-reference')).toHaveCount(1);
  await panel.getByRole('button', { name: locale === 'en-US' ? 'Select assistant model' : uiText(locale, '选择助手模型'), exact: true }).click();
  await panel.locator('.assistant-model-option').filter({ hasText: '简洁模拟' }).click();
  await panel.locator('.assistant-send').click();
  await expect(panel.locator('.assistant-message-assistant')).toContainText(copy.demo.read.split('{0}')[0]);
  await expect(panel.locator('.assistant-stop')).toHaveCount(0);
  expect(await editor.innerText()).toBe(original);
  await page.screenshot({ path: testInfo.outputPath(`ai-demo-${locale}.png`) });
});

test('shows English startup recovery when the saved language is English and loading fails', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('tano.preference.locale', 'en-US'));
  // Vite may serve the dynamic import without an extension or with a cache-busting query.
  let blocked = false;
  await page.route(/\/src\/start(?:\.ts)?(?:\?|$)/, route => { blocked = true; return route.abort(); });
  await page.goto('http://127.0.0.1:43845');
  await expect(page.getByRole('status')).toHaveText('Unable to open Tano');
  expect(blocked).toBe(true);
  await expect(page.getByRole('button', { name: 'Reload', exact: true })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en-US');
});

test('switches desktop pages live, preserves document content and remembers the language', async ({ page }, testInfo) => {
  await useLegacySettingsPanel(page);
  await page.goto('http://127.0.0.1:43845');
  await page.locator('.ProseMirror').first().waitFor();
  const original = await page.locator('.ProseMirror').first().innerText();
  await page.getByRole('button', { name: /^切换上下文：/ }).click();
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await page.getByRole('combobox', { name: '界面语言', exact: true }).selectOption('en-US');
  await expect(page.locator('[data-settings-nav="general"]')).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('#settings-title')).toHaveText('General');
  await expect(page.locator('[data-settings-key="general.locale"]')).toContainText('Switch the interface language immediately.');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en-US');
  await page.screenshot({ path: testInfo.outputPath('english-general.png') });
  for (const [id, name] of Object.entries({
    appearance: 'Appearance', editor: 'Editor', shortcuts: 'Keyboard shortcuts', 'module.assistant': 'Assistant',
    'workspace.general': 'General settings', 'workspace.markdown': 'Markdown & formatting', about: 'About Tano',
  })) {
    await page.locator(`[data-settings-nav="${id}"]`).click();
    await expect(page.locator('#settings-title')).toHaveText(name);
    expect(await page.locator('.settings-main').evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  }
  await page.getByRole('button', { name: 'Close settings', exact: true }).click();
  await expect(page.getByRole('button', { name: 'New document', exact: true })).toBeVisible();
  expect(await page.locator('.ProseMirror').first().innerText()).toBe(original);
  await page.screenshot({ path: testInfo.outputPath('english-workbench.png') });
  await page.reload();
  await expect(page.getByRole('button', { name: 'New document', exact: true })).toBeVisible();
  await page.getByRole('button', { name: /^Switch context:/ }).click();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.setViewportSize({ width: 900, height: 700 });
  expect(await page.locator('.settings-dialog').evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  await page.getByRole('combobox', { name: 'Language', exact: true }).selectOption('zh-CN');
  await expect(page.locator('#settings-title')).toHaveText('通用');
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN');
});

test('settings registry refreshes the active heading after a language switch', { tag: '@dev' }, async ({ page }) => {
  await page.goto('http://127.0.0.1:43845');
  await page.locator('.ProseMirror').first().waitFor();
  await page.getByRole('button', { name: /^切换上下文：/ }).click();
  await page.getByRole('button', { name: '设置', exact: true }).click();
  const heading = page.locator('.settings-shell #settings-title');
  await expect(heading).toHaveText('通用');
  await page.getByRole('combobox', { name: '界面语言', exact: true }).selectOption('en-US');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en-US');
  test.fail(true, 'The developer settings registry still caches translated navigation labels');
  await expect(heading).toHaveText('General');
});

test('switches the four new locales through settings without changing Markdown', { tag: '@dev' }, async ({ page }, testInfo) => {
  await page.goto('http://127.0.0.1:43845');
  const editor = page.locator('.ProseMirror').first();
  await editor.waitFor();
  const original = await editor.innerText();
  await page.getByRole('button', { name: /^切换上下文：/ }).click();
  await page.getByRole('button', { name: '设置', exact: true }).click();
  for (const locale of ['zh-TW', 'ja-JP', 'es-ES', 'de-DE']) {
    await page.locator('[data-settings-key="general.locale"] select').selectOption(locale);
    await expect(page.locator('html')).toHaveAttribute('lang', locale);
    expect(await page.evaluate(() => localStorage.getItem('tano.preference.locale'))).toBe(locale);
    await expect(page.locator('#settings-title')).toHaveText(uiText(locale, '通用'));
    await expect(page.locator('[data-settings-nav="modules.manage"]')).toContainText(uiText(locale, '模块管理'));
    const pages = page.locator('[data-settings-nav]');
    for (let index = 0; index < await pages.count(); index++) {
      await pages.nth(index).click();
      expect(await page.locator('.settings-main').evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    }
    await page.locator('[data-settings-nav="general"]').click();
    await page.setViewportSize({ width: 900, height: 700 });
    expect(await page.locator('.settings-dialog').evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`settings-${locale}.png`) });
  }
  await page.locator('.settings-close').click();
  expect(await editor.innerText()).toBe(original);
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('lang', 'de-DE');
  await editor.waitFor();
  expect(await editor.innerText()).toBe(original);
});
