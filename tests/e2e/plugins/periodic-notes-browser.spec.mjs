// SPDX-License-Identifier: Apache-2.0
import { test, expect } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';

test.use({ locale: 'zh-CN', viewport: { width: 1440, height: 940 } });

const origin = process.env.TANO_PLUGIN_TEST_URL ?? 'http://127.0.0.1:43845';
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

  // 2. Enable periodic-notes in Market -> 内置插件
  await page.evaluate(() => {
    const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
    store.openPluginsTab({ section: 'plugins' });
  });
  const builtinSection = page.locator('[aria-label="内置插件"]');
  await expect(builtinSection).toBeVisible();
  const toggle = builtinSection.locator('[data-autp-id="market-builtin-toggle-periodic-notes"]');
  await expect(toggle).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');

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
  const autpInfo = await page.evaluate(async (modUrl) => {
    const app = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__;
    const pinia = app.config.globalProperties.$pinia;
    const store = pinia._s.get('workspace');
    const rt = store.pluginRuntime.find((r) => r.id === 'periodic-notes');
    const navView = rt?.views?.find((v) => v.id === 'nav');
    const runtimeMod = await import(modUrl);
    const host = runtimeMod.resolveWorkbenchUiTreeHost?.(pinia);
    const queried = host ? await host.query({ hasAction: 'navigate' }) : { matches: [] };
    const prevNode = queried.matches.find((m) => m.id.includes('periodic-nav-prev'));
    const actPrev =
      host && prevNode
        ? await host.act({ nodeId: prevNode.id, action: 'navigate' }, { access: 'read' })
        : null;
    return {
      hasUiTreeProvider: Boolean(navView?.hasUiTreeProvider),
      matchCount: queried.matches.length,
      prevId: prevNode?.id ?? '',
      prevUntrusted: prevNode?.untrustedSource ?? '',
      actPrevOk: Boolean(actPrev?.ok),
    };
  }, runtimeUrl);
  expect(autpInfo.hasUiTreeProvider).toBe(true);
  expect(autpInfo.matchCount).toBeGreaterThanOrEqual(3);
  expect(autpInfo.prevId).toContain(':pheader:periodic-notes:nav:cpv:');
  expect(autpInfo.prevUntrusted).toBe('periodic-notes');
  expect(autpInfo.actPrevOk).toBe(true);
  await expect.poll(() =>
    page.evaluate(() => {
      const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
      return store.active?.path ?? '';
    }),
  ).not.toBe(todayPath);

  // Navigate back to today via ui.act on the updated periodic-nav-today node
  const backTodayOk = await page.evaluate(async (modUrl) => {
    const app = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__;
    const pinia = app.config.globalProperties.$pinia;
    const runtimeMod = await import(modUrl);
    const host = runtimeMod.resolveWorkbenchUiTreeHost?.(pinia);
    const queried = host ? await host.query({ hasAction: 'navigate' }) : { matches: [] };
    const todayNode = queried.matches.find((m) => m.id.includes('periodic-nav-today'));
    if (!host || !todayNode) return false;
    const res = await host.act({ nodeId: todayNode.id, action: 'navigate' }, { access: 'read' });
    return Boolean(res.ok);
  }, runtimeUrl);
  expect(backTodayOk).toBe(true);
  await expect.poll(() =>
    page.evaluate(() => {
      const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
      return store.active?.path ?? '';
    }),
  ).toBe(todayPath);

  await page.screenshot({ path: resolve(artifactDir, 'daily-nav-light.png') });

  // Verify Dark mode and third-party warm paper theme rendering via host appearance controller
  await page.evaluate(async () => {
    const { applyTheme } = await import('/@fs/C:/Users/Freesia/Desktop/Projects/Tano/packages/workbench/src/appearance/theme.ts');
    applyTheme('dark');
  });
  await page.waitForTimeout(250);
  await page.screenshot({ path: resolve(artifactDir, 'daily-nav-dark.png') });
  await page.evaluate(async () => {
    const { applyAppearance } = await import('/@fs/C:/Users/Freesia/Desktop/Projects/Tano/packages/workbench/src/appearance/theme.ts');
    applyAppearance(
      {
        id: 'custom:paper',
        light: {
          surface: '#f7f3ea',
          paper: '#fbf8f1',
          ink: '#2c2620',
          muted: '#7a6f63',
          border: '#e3dacb',
          accent: '#8b5e3c',
        },
        dark: {},
      },
      undefined,
      undefined,
      'light',
    );
  });
  await page.waitForTimeout(250);
  await page.screenshot({ path: resolve(artifactDir, 'daily-nav-paper.png') });
  await page.evaluate(async () => {
    const { applyAppearance } = await import('/@fs/C:/Users/Freesia/Desktop/Projects/Tano/packages/workbench/src/appearance/theme.ts');
    applyAppearance(undefined, undefined, undefined, 'light');
  });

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
  await page.evaluate(() => {
    const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
    store.openPluginsTab({ section: 'plugins' });
  });
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'false');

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
