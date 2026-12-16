// SPDX-License-Identifier: Apache-2.0
import { expect, test } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';

test.use({ locale: 'zh-CN' });

const ORIGIN = process.env.TANO_PLUGIN_TEST_URL ?? 'http://127.0.0.1:43845';

const SAMPLE_BIB = `
@article{zhang2024rag,
  author = {张三 and 欧阳修 and 李四 and 王小明},
  title = {面向中文科研写作的检索增强生成综述},
  journal = {计算机学报},
  year = {2024},
  volume = {47},
  number = {3},
  pages = {512--530},
  doi = {10.11897/SP.J.1016.2024.00512}
}

@inproceedings{vaswani2017attention,
  author = {Vaswani, Ashish and Shazeer, Noam and Parmar, Niki and Uszkoreit, Jakob},
  title = {Attention Is All You Need},
  booktitle = {Advances in Neural Information Processing Systems},
  year = {2017},
  publisher = {Curran Associates},
  pages = {5998--6008},
  doi = {10.48550/arXiv.1706.03762}
}

@book{knuth1997art,
  author = {Donald E. Knuth},
  title = {The Art of Computer Programming, Vol. 1},
  publisher = {Addison-Wesley},
  address = {Reading, MA},
  year = {1997}
}

@phdthesis{li2023thesis,
  author = {李, 明},
  title = {多智能体文档协作系统关键技术研究},
  school = {清华大学},
  address = {北京},
  year = {2023}
}

@online{zotero2026api,
  author = {{Zotero Project}},
  title = {Zotero Web API v3 Documentation},
  organization = {Zotero},
  date = {2026-01-15},
  urldate = {2026-12-11},
  url = {https://www.zotero.org/support/dev/web_api/v3/start}
}
`;

async function waitForWorkbench(page) {
  await page.waitForFunction(() => {
    const store = document.querySelector('#app[data-v-app], #app > [data-v-app]')?.__vue_app__?.config.globalProperties.$pinia?._s.get('workspace');
    return Boolean(
      store?.workspace &&
        store.workspace.files?.length > 0 &&
        !store.workspaceLoading?.objects &&
        !store.workspaceLoading?.plugins,
    );
  });
  await expect(page.getByRole('textbox', { name: 'Markdown 文档编辑器', exact: true })).toBeVisible({ timeout: 15000 });
  await page.waitForURL(/\/p\//, { timeout: 15000 }).catch(() => {});
}

test('zotero-citations: .bib import, citation insertion, sidebar, bibliography, AUTP visibility, light/dark themes, and unload degradation', async ({ page }) => {
  test.setTimeout(90000);
  await page.setViewportSize({ width: 1440, height: 920 });

  const errors = [];
  let fetchedAtBoot = false;
  page.on('pageerror', (err) => errors.push(String(err)));
  page.on('request', (req) => {
    if (req.url().includes('zotero-citations/bundle.tano-plugin.json')) {
      fetchedAtBoot = true;
    }
  });

  const artifactDir = resolve('artifacts/plugins/zotero-citations');
  mkdirSync(artifactDir, { recursive: true });
  const tempBibPath = resolve(artifactDir, 'demo-sample.bib');
  writeFileSync(tempBibPath, SAMPLE_BIB, 'utf8');

  try {
    // 1. Fresh boot: zotero-citations is disabled by default & not fetched at startup
    await page.goto(ORIGIN);
    await waitForWorkbench(page);
    expect(fetchedAtBoot).toBe(false);

    // 2. Enable zotero-citations from Marketplace -> 插件 -> 内置插件 (real factory distro toggle!)
    await page.evaluate(() => {
      const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
      store.openPluginsTab({ section: 'plugins' });
    });
    const builtinSection = page.locator('[aria-label="内置插件"]');
    await expect(builtinSection).toBeVisible();
    const toggle = builtinSection.locator('[data-autp-id="market-builtin-toggle-zotero-citations"]');
    await expect(toggle).toBeVisible();
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', 'true', { timeout: 15000 });

    // Authorize device execution if prompted or still blocked
    const trustBtn = page.getByRole('button', { name: /信任并授权运行|授权此版本运行|批准/ });
    if (await trustBtn.isVisible().catch(() => false)) {
      await trustBtn.click();
    }
    await page.evaluate(async () => {
      const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
      const rt = store.pluginRuntime.find((row) => row.id === 'zotero-citations');
      if (rt?.status === 'blocked' && typeof store.authorizePlugin === 'function') {
        await store.authorizePlugin('zotero-citations');
      }
    });

    await expect.poll(() =>
      page.evaluate(() => {
        const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
        return store.pluginRuntime.find((row) => row.id === 'zotero-citations')?.status;
      }),
    ).toMatch(/idle|running/);

    // 3. Open the library tab view -> wakes lazy worker & shows header import action
    await page.evaluate(() => {
      const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
      return store.openPluginView('zotero-citations', 'library');
    });

    await expect.poll(() =>
      page.evaluate(() => {
        const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
        return store.pluginRuntime.find((row) => row.id === 'zotero-citations')?.status;
      }),
    ).toBe('running');

    const toolbar = page.getByRole('toolbar', { name: '文献库操作' });
    await expect(toolbar).toBeVisible();
    const libSurface = page.locator('.plugin-surface[data-plugin="zotero-citations"]');
    const libFrame = libSurface
      .frameLocator('iframe[title="插件界面隔离容器"]')
      .frameLocator('iframe[title="插件自定义界面"]');
    await expect(libFrame.getByRole('heading', { name: '文献库', exact: true })).toBeVisible();

    // 4. Import local .bib file through the header accept=".bib,.json" file input
    await toolbar.locator('input[type="file"][accept=".bib,.json"]').setInputFiles(tempBibPath);
    await expect(libFrame.getByText('面向中文科研写作的检索增强生成综述')).toBeVisible({ timeout: 15000 });
    await expect(libFrame.getByText('Attention Is All You Need')).toBeVisible();
    await expect(libFrame.getByText('多智能体文档协作系统关键技术研究')).toBeVisible();

    // Screenshot in light theme
    await page.screenshot({ path: resolve(artifactDir, 'library-light.png'), animations: 'disabled' });

    // Switch to dark theme via Tano's real theme controller so isolated iframes receive dark tokens
    const themeUrl = `/@fs/${resolve('packages/workbench/src/appearance/theme.ts').replaceAll('\\', '/')}`;
    await page.evaluate(async (modUrl) => {
      const themeMod = await import(modUrl);
      themeMod.applyTheme('dark');
    }, themeUrl);
    await page.waitForTimeout(300);
    await page.screenshot({ path: resolve(artifactDir, 'library-dark.png'), animations: 'disabled' });
    await page.evaluate(async (modUrl) => {
      const themeMod = await import(modUrl);
      themeMod.applyTheme('light');
    }, themeUrl);
    await page.waitForTimeout(200);

    // 5. Create a Markdown document with one valid citation + one missing citation
    await page.evaluate(async () => {
      const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
      await store.create(
        'research-draft.md',
        false,
        '# 科研写作测试\n\n本研究参考了最新综述 [@zhang2024rag]，并标注一处缺失引用 [@missing2026]。\n\n继续补充：',
      );
    });
    await expect.poll(() =>
      page.evaluate(() => {
        const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
        return store.active?.path;
      }),
    ).toBe('research-draft.md');

    // 6. Trigger command "插入引用" -> ui.pick dialog -> choose vaswani2017attention
    const insertRun = page.evaluate(() => {
      const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
      const rt = store.pluginRuntime.find((r) => r.id === 'zotero-citations');
      return store.interactWithPlugin({
        workspaceId: store.workspace.id,
        pluginId: 'zotero-citations',
        instanceId: rt.instanceId,
        kind: 'command',
        name: 'insert-citation',
        payload: { fileId: store.active.id },
      });
    });

    const pickDialog = page.getByRole('dialog', { name: '插入文献引用' });
    await expect(pickDialog).toBeVisible();
    await pickDialog.getByRole('textbox').fill('Attention');
    await pickDialog.getByRole('button', { name: /Attention Is All You Need/ }).click();
    await insertRun;

    await expect.poll(() =>
      page.evaluate(() => {
        const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
        return store.active?.content ?? '';
      }),
    ).toContain('[@vaswani2017attention]');

    // 7. Open documentSidebar view「引用」and verify ordered citations + missing highlight
    await page.evaluate(() => {
      const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
      store.openPluginView('zotero-citations', 'citations');
    });

    const sidebarSurface = page.locator('aside.inspector .plugin-surface[data-plugin="zotero-citations"]');
    await expect(sidebarSurface).toBeVisible();
    const sidebarFrame = sidebarSurface
      .frameLocator('iframe[title="插件界面隔离容器"]')
      .frameLocator('iframe[title="插件自定义界面"]');
    await expect(sidebarFrame.getByText('未解析引用（1）')).toBeVisible({ timeout: 15000 });
    await expect(sidebarFrame.getByText('@missing2026')).toBeVisible();
    await expect(sidebarFrame.getByText('面向中文科研写作的检索增强生成综述')).toBeVisible();
    await expect(sidebarFrame.getByText('Attention Is All You Need')).toBeVisible();

    // Verify missing citation decoration was registered in plugin runtime state
    const decoCount = await page.evaluate(() => {
      const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
      const rt = store.pluginRuntime.find((r) => r.id === 'zotero-citations');
      return rt?.decorations?.[store.active.id]?.length ?? 0;
    });
    expect(decoCount).toBe(1);

    // 8. Click「生成参考文献」inside the sidebar -> verify <!-- tano:bibliography --> written & idempotent
    await sidebarFrame.locator('[data-autp-id="citations-generate-bib"]').click();
    await expect.poll(() =>
      page.evaluate(() => {
        const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
        return store.active?.content ?? '';
      }),
    ).toContain('<!-- tano:bibliography -->');

    const contentAfterFirstBib = await page.evaluate(() => {
      const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
      return store.active?.content ?? '';
    });
    const unescapedBib = contentAfterFirstBib.replace(/\\\[/g, '[');
    expect(unescapedBib).toContain('[1] VASWANI A, SHAZEER N, PARMAR N, et al.');
    expect(unescapedBib).toContain('[2] 张三, 欧阳修, 李四, 等.');
    expect(contentAfterFirstBib).toContain('<!-- /tano:bibliography -->');

    await page.screenshot({ path: resolve(artifactDir, 'sidebar-citations.png'), animations: 'disabled' });

    // Re-click「生成参考文献」-> idempotent
    await sidebarFrame.locator('[data-autp-id="citations-generate-bib"]').click();
    await page.waitForTimeout(400);
    const contentAfterSecondBib = await page.evaluate(() => {
      const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
      return store.active?.content ?? '';
    });
    expect(contentAfterSecondBib).toBe(contentAfterFirstBib);

    // 9. Verify real AUTP visibility via workbench runtime resolveWorkbenchUiTreeHost(pinia)
    const runtimeUrl = `/@fs/${resolve('packages/workbench/src/runtime.ts').replaceAll('\\', '/')}`;
    const autpSummary = await page.evaluate(async (modUrl) => {
      const app = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__;
      const pinia = app.config.globalProperties.$pinia;
      const runtimeMod = await import(modUrl);
      const host = runtimeMod.resolveWorkbenchUiTreeHost?.(pinia);
      const snapshot = host ? await host.inspect({ format: 'compact', depth: 6 }) : null;
      const text = typeof snapshot?.compact === 'string'
        ? snapshot.compact
        : typeof snapshot?.tree === 'string'
          ? snapshot.tree
          : JSON.stringify(snapshot ?? null);
      return {
        available: Boolean(host),
        mentionsCitations: text.includes('引用') || text.includes('zotero-citations') || text.includes('文献库'),
        mentionsIframeInternalAutpId: text.includes('citations-generate-bib'),
        excerpt: text.slice(0, 800),
      };
    }, runtimeUrl);
    console.log('[zotero-citations AUTP]', JSON.stringify(autpSummary));
    expect(autpSummary.available).toBe(true);

    // 10. Unload / disable plugin via Marketplace Built-in toggle -> verify graceful degradation
    await page.evaluate(() => {
      const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
      store.openPluginsTab({ section: 'plugins' });
    });
    const disableToggle = page.locator('[aria-label="内置插件"] [data-autp-id="market-builtin-toggle-zotero-citations"]');
    await expect(disableToggle).toBeVisible();
    await disableToggle.click();
    await expect(disableToggle).toHaveAttribute('aria-checked', 'false', { timeout: 15000 });

    await expect.poll(() =>
      page.evaluate(() => {
        const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
        return store.pluginRuntime.find((r) => r.id === 'zotero-citations')?.status ?? 'unloaded';
      }),
    ).toBe('unloaded');

    const contentAfterDisable = await page.evaluate(async () => {
      const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
      const doc = store.documents.find((d) => d.path === 'research-draft.md');
      return doc?.content ?? '';
    });
    expect(contentAfterDisable).toBe(contentAfterFirstBib);
    expect(errors).toEqual([]);
  } finally {
    rmSync(tempBibPath, { force: true });
  }
});
