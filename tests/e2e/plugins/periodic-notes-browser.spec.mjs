// SPDX-License-Identifier: Apache-2.0
import { test, expect } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { factoryPluginTestUrl as origin, toggleBuiltin } from '../../fixtures/factory-plugin.mjs';

test.use({ locale: 'zh-CN', viewport: { width: 1440, height: 940 } });

const artifactDir = resolve('artifacts/plugins/periodic-notes');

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
  await expect(page.getByRole('textbox', { name: 'Markdown 文档编辑器', exact: true })).toBeVisible();
}

async function navigateWithAutp(page, moduleUrl, idSuffix) {
  return page.evaluate(async ({ moduleUrl, idSuffix }) => {
    const app = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__;
    const pinia = app.config.globalProperties.$pinia;
    const { resolveWorkbenchUiTreeHost } = await import(moduleUrl);
    const host = resolveWorkbenchUiTreeHost(pinia);
    let matches = [], node, result;
    for (let attempt = 0; attempt < 3; attempt++) {
      ({ matches } = await host.query({ hasAction: 'navigate' }));
      node = matches.find(item => item.id.endsWith(idSuffix));
      if (!node) break;
      result = await host.act({ nodeId: node.id, action: 'navigate' }, { access: 'read' });
      if (result.code !== 'stale_revision') break;
      await new Promise(resolve => requestAnimationFrame(resolve));
    }
    return { matchCount: matches.length, node, result };
  }, { moduleUrl, idSuffix });
}

test('periodic-notes: 4 periods, documentHeader nav, quick capture, assistant tools, plans bridge, AUTP, and unload degrade', async ({ page }) => {
  test.setTimeout(120000);
  await mkdir(artifactDir, { recursive: true });

  const pageErrors = [];
  let fetchedAtBoot = false;
  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('request', (req) => {
    if (req.url().includes('periodic-notes/bundle.tano-plugin.json')) {
      fetchedAtBoot = true;
    }
  });

  await page.goto(origin);
  await waitForWorkbenchReady(page);
  expect(fetchedAtBoot).toBe(false);

  // Remember an ordinary document to verify nav bar hides on non-periodic docs
  const ordinaryDocPath = await page.evaluate(() => {
    const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
    return store.active?.path ?? store.workspace.files.find((f) => f.kind === 'file' && f.path.endsWith('.md'))?.path;
  });

  // 1. Verify Calendar hides "打开当天笔记" when periodic-notes is disabled
  await page.evaluate(() => {
    const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
    store.openCalendarTab();
  });
  await expect(page.locator('.calendar-shell')).toBeVisible();
  await expect(page.locator('[data-autp-id^="calendar-open-daily-note-"]')).toHaveCount(0);

  await toggleBuiltin(page, expect, 'periodic-notes', true);

  // Authorize if blocked (user/factory sandbox trust flow)
  await expect.poll(() =>
    page.evaluate(() => {
      const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
      return store.pluginRuntime.find((r) => r.id === 'periodic-notes')?.status ?? '';
    }),
  ).toMatch(/idle|running|blocked/);

  const statusAfterToggle = await page.evaluate(async () => {
    const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
    const inst = store.installedPlugins.find((p) => p.manifest.id === 'periodic-notes');
    if (inst && !inst.authorized && inst.rule?.integrity) {
      await store.authorizePlugin('periodic-notes', inst.rule.integrity, store.workspace.id);
    }
    return store.pluginRuntime.find((r) => r.id === 'periodic-notes')?.status;
  });
  expect(['idle', 'running']).toContain(statusAfterToggle);

  // 3. Create & open today's daily note via command
  await page.evaluate(async () => {
    const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
    const rt = store.pluginRuntime.find((r) => r.id === 'periodic-notes');
    await store.interactWithPlugin({
      workspaceId: store.workspace.id,
      pluginId: 'periodic-notes',
      instanceId: rt.instanceId,
      kind: 'command',
      name: 'open-daily',
      payload: { workspaceId: store.workspace.id },
    });
  });

  await expect.poll(() =>
    page.evaluate(() => {
      const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
      return store.active?.path ?? '';
    }),
  ).toMatch(/^\d{4}-\d{2}-\d{2}\.md$/);

  const todayPath = await page.evaluate(() => {
    const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
    return store.active.path;
  });

  // Verify documentHeader nav bar renders inside the active daily note
  const headerSlot = page.locator('.plugin-document-slot.slot-documentHeader');
  await expect(headerSlot).toBeVisible();
  const navFrame = headerSlot
    .frameLocator('iframe[title="插件界面隔离容器"]')
    .frameLocator('iframe[title="插件自定义界面"]');
  await expect(navFrame.locator('[data-autp-id="periodic-nav-prev"]')).toBeVisible();
  await expect(navFrame.locator('[data-autp-id="periodic-nav-today"]')).toBeVisible();
  await expect(navFrame.locator('[data-autp-id="periodic-nav-next"]')).toBeVisible();
  await expect(navFrame.locator('[data-autp-id="periodic-nav-week"]')).toBeVisible();
  await expect(navFrame.locator('[data-autp-id="periodic-nav-month"]')).toBeVisible();

  // Verify AUTP Level 2 documentHeader subtree is mounted in host WorkbenchUiTreeHost,
  // discoverable via ui.query, and actionable via ui.act.
  const runtimeUrl = `/@fs/${resolve('packages/workbench/src/runtime.ts').replaceAll('\\', '/')}`;
  const hasUiTreeProvider = await page.evaluate(() => {
    const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
    return store.pluginRuntime.find(runtime => runtime.id === 'periodic-notes')?.views
      .find(view => view.id === 'nav')?.hasUiTreeProvider;
  });
  expect(hasUiTreeProvider).toBe(true);
  const autpInfo = await navigateWithAutp(page, runtimeUrl, 'periodic-nav-prev');
  expect(autpInfo.matchCount).toBeGreaterThanOrEqual(3);
  expect(autpInfo.node?.id).toContain(':pheader:periodic-notes:nav:cpv:');
  expect(autpInfo.node?.untrustedSource).toBe('periodic-notes');
  expect(autpInfo.result, autpInfo.result?.message).toMatchObject({ ok: true });
  await expect.poll(() =>
    page.evaluate(() => {
      const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
      return store.active?.path ?? '';
    }),
  ).not.toBe(todayPath);

  // Navigate back to today via ui.act on the updated periodic-nav-today node
  const todayAction = await navigateWithAutp(page, runtimeUrl, 'periodic-nav-today');
  expect(todayAction.result, todayAction.result?.message).toMatchObject({ ok: true });
  await expect.poll(() =>
    page.evaluate(() => {
      const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
      return store.active?.path ?? '';
    }),
  ).toBe(todayPath);

  await page.screenshot({ path: resolve(artifactDir, 'daily-nav-light.png') });

  // Resolve this checkout's real paper palette, including its isolated header view.
  const themeUrl = runtimeUrl.replace('/runtime.ts', '/appearance/theme.ts');
  await page.evaluate(async url => (await import(url)).applyTheme('dark'), themeUrl);
  await page.waitForTimeout(250);
  await page.screenshot({ path: resolve(artifactDir, 'daily-nav-dark.png') });
  await page.evaluate(async url => {
    const { applyAppearance } = await import(url);
    const { default: paper } = await import(url.replace('/workbench/src/appearance/theme.ts', '/distro-docs/src/plugins/theme-paper/manifest.json'));
    applyAppearance(paper.appearance.colors[0], undefined, undefined, 'light');
  }, themeUrl);
  await page.waitForTimeout(250);
  await page.screenshot({ path: resolve(artifactDir, 'daily-nav-paper.png') });
  await page.evaluate(async url => {
    (await import(url)).applyAppearance(undefined, undefined, undefined, 'light');
  }, themeUrl);

  // 4. Navigate via nav bar buttons: prev -> today -> week -> month -> year
  await navFrame.locator('[data-autp-id="periodic-nav-prev"]').click();
  await expect.poll(() =>
    page.evaluate(() => {
      const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
      return store.active?.path ?? '';
    }),
  ).not.toBe(todayPath);

  await navFrame.locator('[data-autp-id="periodic-nav-today"]').click();
  await expect.poll(() =>
    page.evaluate(() => {
      const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
      return store.active?.path ?? '';
    }),
  ).toBe(todayPath);

  await navFrame.locator('[data-autp-id="periodic-nav-week"]').click();
  await expect.poll(() =>
    page.evaluate(() => {
      const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
      return store.active?.path ?? '';
    }),
  ).toMatch(/^\d{4}-W\d{2}\.md$/);

  await navFrame.locator('[data-autp-id="periodic-nav-month"]').click();
  await expect.poll(() =>
    page.evaluate(() => {
      const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
      return store.active?.path ?? '';
    }),
  ).toMatch(/^\d{4}-\d{2}\.md$/);

  await navFrame.locator('[data-autp-id="periodic-nav-year"]').click();
  await expect.poll(() =>
    page.evaluate(() => {
      const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
      return store.active?.path ?? '';
    }),
  ).toMatch(/^\d{4}\.md$/);

  // Switch to an ordinary non-periodic note -> documentHeader slot MUST disappear
  await page.evaluate(async (path) => {
    const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
    const file = store.workspace.files.find((f) => f.kind === 'file' && f.path === path);
    if (file) await store.openFile(file);
  }, ordinaryDocPath);
  await expect(headerSlot).toHaveCount(0);
  // AUTP documentHeader subtree must also be withdrawn on non-periodic notes
  const navMatchesOnOrdinaryDoc = await page.evaluate(async (modUrl) => {
    const app = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__;
    const pinia = app.config.globalProperties.$pinia;
    const runtimeMod = await import(modUrl);
    const host = runtimeMod.resolveWorkbenchUiTreeHost?.(pinia);
    const queried = host ? await host.query({ hasAction: 'navigate' }) : { matches: [] };
    return queried.matches.filter((m) => m.untrustedSource === 'periodic-notes').length;
  }, runtimeUrl);
  expect(navMatchesOnOrdinaryDoc).toBe(0);

  // 5. Quick Capture via command + ui.prompt
  const capturePromise = page.evaluate(async () => {
    const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
    const rt = store.pluginRuntime.find((r) => r.id === 'periodic-notes');
    await store.interactWithPlugin({
      workspaceId: store.workspace.id,
      pluginId: 'periodic-notes',
      instanceId: rt.instanceId,
      kind: 'command',
      name: 'quick-capture',
      payload: { workspaceId: store.workspace.id },
    });
  });
  const promptDialog = page.locator('dialog[open], [role="dialog"]').filter({ hasText: '快速记录' }).first();
  await expect(promptDialog).toBeVisible();
  await promptDialog.locator('input, textarea').first().fill('浏览器演示快速记录条目');
  await page.screenshot({ path: resolve(artifactDir, 'quick-capture-prompt.png') });
  await promptDialog.getByRole('button', { name: '记录' }).click();
  await capturePromise;

  // Verify captured line landed in today's daily note under ## 记录
  const afterCapture = await page.evaluate(async (path) => {
    const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
    const file = store.workspace.files.find((f) => f.kind === 'file' && f.path === path);
    if (file) await store.openFile(file);
    return store.active?.content ?? '';
  }, todayPath);
  expect(afterCapture).toMatch(/- \d{2}:\d{2} 浏览器演示快速记录条目/);

  // 6. Assistant tools & @今日笔记 context provider
  const assistantCheck = await page.evaluate(async () => {
    const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
    const writeRes = await store.invokePluginAssistantTool(
      'periodic-notes',
      'append_to_daily_note',
      { text: '同页助手提案追加记录', heading: '## 记录' },
    );
    const readRes = await store.invokePluginAssistantTool(
      'periodic-notes',
      'open_periodic_note',
      { period: 'day', offset: 0 },
    );
    const ctxRes = await store.queryPluginAssistantContext('periodic-notes', 'daily-note', '');
    return { writeRes, readRes, ctxRes };
  });
  expect(assistantCheck.writeRes.path).toBe(todayPath);
  expect(assistantCheck.readRes).toMatchObject({ found: true, opened: true, path: todayPath });
  expect(assistantCheck.ctxRes.content).toContain('同页助手提案追加记录');

  // 7. Calendar bidirectional bridge: "打开当天笔记" visible & works via CapabilityBridge
  await page.evaluate(() => {
    const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
    store.openCalendarTab();
  });
  await expect(page.locator('.calendar-shell')).toBeVisible();
  const calNoteButtons = page.locator('[data-autp-id^="calendar-open-daily-note-"]');
  await expect(calNoteButtons.first()).toBeAttached();
  const todayKey = todayPath.replace(/\.md$/, '');
  const todayNoteBtn = page.locator(`[data-autp-id="calendar-open-daily-note-${todayKey}"]`).first();
  if (await todayNoteBtn.count()) {
    await todayNoteBtn.locator('..').hover();
  } else {
    await calNoteButtons.first().locator('..').hover();
  }
  await page.waitForTimeout(150);
  await page.screenshot({ path: resolve(artifactDir, 'calendar-daily-note-entry.png') });

  // Click one calendar day's "打开当天笔记" button
  await calNoteButtons.first().click({ force: true });
  await expect.poll(() =>
    page.evaluate(() => {
      const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
      return store.active?.path ?? '';
    }),
  ).toMatch(/^\d{4}-\d{2}-\d{2}\.md$/);

  // 8. Disable periodic-notes -> nav bar gone, calendar entry hidden, workspace files intact
  await toggleBuiltin(page, expect, 'periodic-notes', false);

  // Calendar entry disappears immediately
  await page.evaluate(() => {
    const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
    store.openCalendarTab();
  });
  await expect(page.locator('[data-autp-id^="calendar-open-daily-note-"]')).toHaveCount(0);

  // All created periodic notes remain intact as ordinary Markdown files
  const remainingPaths = await page.evaluate(() => {
    const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
    return store.workspace.files.filter((f) => f.kind === 'file').map((f) => f.path);
  });
  expect(remainingPaths).toContain(todayPath);
  expect(remainingPaths.some((p) => /^\d{4}-W\d{2}\.md$/.test(p))).toBe(true);
  expect(remainingPaths.some((p) => /^\d{4}-\d{2}\.md$/.test(p))).toBe(true);
  expect(remainingPaths.some((p) => /^\d{4}\.md$/.test(p))).toBe(true);
  expect(pageErrors).toEqual([]);
});
