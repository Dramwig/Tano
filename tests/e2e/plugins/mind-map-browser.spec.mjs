// SPDX-License-Identifier: Apache-2.0
import { mkdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { test, expect } from '@playwright/test';

test.use({ locale: 'zh-CN' });

const origin = process.env.TANO_PLUGIN_TEST_URL ?? 'http://127.0.0.1:43845';
const artifactDir = resolve('artifacts/plugins/mind-map');

async function waitForWorkspace(page) {
  await page.waitForFunction(
    () => {
      const store = document
        .querySelector('#app[data-v-app], #app > [data-v-app]')
        ?.__vue_app__?.config.globalProperties.$pinia?._s.get('workspace');
      return Boolean(store?.workspace && !store.loading && store.installedPlugins.length > 0);
    },
    undefined,
    { timeout: 30000 },
  );
  await page.waitForTimeout(300);
}

test('mind-map factory module: code blocks, doc preview, .mindmap.md editing & undo, themes, 500-node render, AUTP, and unload degradation', async ({
  page,
}) => {
  test.setTimeout(120000);
  await mkdir(artifactDir, { recursive: true });
  await page.setViewportSize({ width: 1360, height: 960 });

  const pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(String(err)));
  page.on('console', (msg) => {
    if (msg.type() === 'error' || msg.type() === 'warning') {
      console.log(`[browser ${msg.type()}]`, msg.text());
    }
  });

  await page.goto(origin);
  await waitForWorkspace(page);

  // 1. Verify mind-map is disabled by default in a fresh profile
  const initialStatus = await page.evaluate(() => {
    const store = document
      .querySelector('#app[data-v-app], #app > [data-v-app]')
      .__vue_app__.config.globalProperties.$pinia._s.get('workspace');
    return {
      installed: store.installedPlugins.some((p) => p.manifest.id === 'mind-map' && p.enabled),
      runtime: store.pluginRuntime.find((r) => r.id === 'mind-map')?.status ?? null,
    };
  });
  expect(initialStatus.installed).toBe(false);
  expect(initialStatus.runtime).toBeNull();

  // 2. Enable built-in factory sandboxed mind-map module (same path as Marketplace installFromCatalog)
  const bundlePkg = JSON.parse(
    await readFile(resolve('packages/distro-docs/src/plugins/mind-map/bundle.tano-plugin.json'), 'utf8'),
  );
  await page.evaluate(async (pkg) => {
    const store = document
      .querySelector('#app[data-v-app], #app > [data-v-app]')
      .__vue_app__.config.globalProperties.$pinia._s.get('workspace');
    await store.changePlugin({ install: pkg.manifest, package: pkg, scope: 'user' }, store.workspace.id);
    const installed = store.installedPlugins.find((p) => p.manifest.id === 'mind-map');
    if (installed && !installed.authorized && installed.rule?.integrity) {
      await store.authorizePlugin('mind-map', installed.rule.integrity, store.workspace.id, { allWorkspaces: true });
    }
  }, bundlePkg);

  // Lazy activation: mind-map stays idle until a markmap/mindmap code block, slash command, command, or .mindmap.md triggers it
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const store = document
            .querySelector('#app[data-v-app], #app > [data-v-app]')
            .__vue_app__.config.globalProperties.$pinia._s.get('workspace');
          const rt = store.pluginRuntime.find((r) => r.id === 'mind-map');
          const renderer = store.pluginCodeBlockRenderers.find((r) => r.pluginId === 'mind-map');
          const slash = store.pluginSlashCommands.find((c) => c.pluginId === 'mind-map');
          return {
            status: rt?.status ?? null,
            languages: renderer?.languages ?? [],
            hasSlash: Boolean(slash && slash.id === 'mindmap'),
          };
        }),
      { timeout: 15000 },
    )
    .toEqual({ status: 'idle', languages: ['markmap', 'mindmap'], hasSlash: true });

  // 3. Create Markdown document with markmap, mindmap, and reserved mermaid code blocks
  const demoDoc = `# Tano 思维导图验收

## 架构目标
- 微内核与沙箱域
  - 能力声明与审批
  - 卸载降级
- Markdown 唯一事实源

## 导图代码块

\`\`\`markmap
# 产品路线图
## Q1 基础设施
- 微内核收口
- 沙箱能力桥
## Q2 内容插件
- 思维导图
- 排版整理
\`\`\`

\`\`\`mindmap
- 学习笔记
  - 前端架构
  - 分布式系统
\`\`\`

\`\`\`mermaid
graph LR
  A[宿主 Mermaid] --> B[不被导图接管]
\`\`\`
`;

  await page.evaluate(async (content) => {
    const store = document
      .querySelector('#app[data-v-app], #app > [data-v-app]')
      .__vue_app__.config.globalProperties.$pinia._s.get('workspace');
    await store.create('mindmap-demo.md', false, content);
    const file = store.workspace.files.find((f) => f.path === 'mindmap-demo.md');
    if (file) await store.openFile(file);
  }, demoDoc);

  // Opening mindmap-demo.md wakes mind-map on demand via onCodeBlock:markmap / onCodeBlock:mindmap
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const store = document
            .querySelector('#app[data-v-app], #app > [data-v-app]')
            .__vue_app__.config.globalProperties.$pinia._s.get('workspace');
          return store.pluginRuntime.find((r) => r.id === 'mind-map')?.status;
        }),
      { timeout: 20000 },
    )
    .toBe('running');

  // Verify markmap & mindmap blocks are rendered by mind-map plugin, while mermaid is NOT
  const markmapBlocks = page.locator('.tano-plugin-code-block[data-language="markmap"]');
  const mindmapBlocks = page.locator('.tano-plugin-code-block[data-language="mindmap"]');
  await expect(markmapBlocks).toHaveCount(1, { timeout: 15000 });
  await expect(mindmapBlocks).toHaveCount(1, { timeout: 15000 });
  await expect(page.locator('.tano-plugin-code-block[data-language="mermaid"]')).toHaveCount(0);

  const blockInner = markmapBlocks
    .first()
    .frameLocator('iframe[title="插件界面隔离容器"]')
    .frameLocator('iframe[title="插件自定义界面"]');
  await expect(blockInner.locator('g.mm-node')).toHaveCount(7, { timeout: 15000 });
  await expect(blockInner.locator('svg.mm-svg')).toContainText('产品路线图');

  // Click collapse dot on Q1 branch inside code block and verify child count collapses
  await blockInner.locator('g.mm-collapse-btn').first().click({ force: true });
  await expect(blockInner.locator('g.mm-node')).toHaveCount(5, { timeout: 5000 });
  // Expand back
  await blockInner.locator('[data-autp-id="mindmap-ctrl-expand-all"]').click();
  await expect(blockInner.locator('g.mm-node')).toHaveCount(7, { timeout: 5000 });

  // Verify AUTP Level 2 mounts BOTH markmap and mindmap code block subtrees independently,
  // discoverable via ui.query and operable via ui.act
  const runtimeUrl = `/@fs/${resolve('packages/workbench/src/runtime.ts').replaceAll('\\', '/')}`;
  const blockAutp = await page.evaluate(async (modUrl) => {
    const app = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__;
    const pinia = app.config.globalProperties.$pinia;
    const runtimeMod = await import(modUrl);
    const host = runtimeMod.resolveWorkbenchUiTreeHost?.(pinia);
    const markmapQ = host ? await host.query({ labelContains: '产品路线图' }) : { matches: [] };
    const mindmapQ = host ? await host.query({ labelContains: '分布式系统' }) : { matches: [] };
    const markmapNode = markmapQ.matches.find((m) => m.id.includes(':pblock:0:markmap:'));
    const mindmapNode = mindmapQ.matches.find((m) => m.id.includes(':pblock:1:mindmap:'));
    const selectRes =
      host && markmapNode
        ? await host.act({ nodeId: markmapNode.id, action: 'select_node' }, { access: 'read' })
        : null;
    const gatedAdd =
      host && mindmapNode
        ? await host.act(
            { nodeId: mindmapNode.id, action: 'add_child', args: { text: 'AUTP代码块子节点' } },
            { access: 'write', allowConfirmed: false },
          )
        : null;
    const confirmedAdd =
      host && mindmapNode
        ? await host.act(
            { nodeId: mindmapNode.id, action: 'add_child', args: { text: 'AUTP代码块子节点' } },
            { access: 'write', allowConfirmed: true },
          )
        : null;
    const store = pinia._s.get('workspace');
    return {
      markmapId: markmapNode?.id ?? '',
      mindmapId: mindmapNode?.id ?? '',
      selectOk: Boolean(selectRes?.ok),
      gatedStatus: gatedAdd?.status ?? null,
      confirmedOk: Boolean(confirmedAdd?.ok),
      docContent: store.active?.content ?? '',
    };
  }, runtimeUrl);
  expect(blockAutp.markmapId).toContain(':pblock:0:markmap:mind-map:block:cpv:');
  expect(blockAutp.mindmapId).toContain(':pblock:1:mindmap:mind-map:block:cpv:');
  expect(blockAutp.selectOk).toBe(true);
  expect(blockAutp.gatedStatus).toBe('confirmation_required');
  expect(blockAutp.confirmedOk).toBe(true);
  expect(blockAutp.docContent).toContain('AUTP代码块子节点');

  await page.screenshot({ path: resolve(artifactDir, '01-codeblock-light.png'), fullPage: true });

  // 4. Run command「以导图查看当前文档」(preview-document)
  await page.evaluate(async () => {
    const store = document
      .querySelector('#app[data-v-app], #app > [data-v-app]')
      .__vue_app__.config.globalProperties.$pinia._s.get('workspace');
    const rt = store.pluginRuntime.find((r) => r.id === 'mind-map');
    const file = store.workspace.files.find((f) => f.path === 'mindmap-demo.md');
    await store.interactWithPlugin({
      workspaceId: store.workspace.id,
      pluginId: 'mind-map',
      instanceId: rt.instanceId,
      kind: 'command',
      name: 'preview-document',
      payload: { workspaceId: store.workspace.id, fileId: file.id },
    });
  });

  // Verify header actions exist on preview tab and SVG renders document headings/lists
  await expect(page.getByRole('button', { name: '适应窗口' }).first()).toBeVisible({ timeout: 15000 });
  await expect(page.getByRole('button', { name: '展开全部' }).first()).toBeVisible();
  await expect(page.getByRole('button', { name: '折叠全部' }).first()).toBeVisible();

  const previewIframe = page
    .frameLocator('iframe[title="插件界面隔离容器"]')
    .last()
    .frameLocator('iframe[title="插件自定义界面"]');
  await expect(previewIframe.locator('svg.mm-svg')).toContainText('Tano 思维导图验收', { timeout: 15000 });
  await expect(previewIframe.locator('svg.mm-svg')).toContainText('微内核与沙箱域');
  await page.screenshot({ path: resolve(artifactDir, '02-document-preview-light.png'), fullPage: true });

  // 5. Run command「新建导图」(create) -> creates 未命名导图.mindmap.md and opens editable view
  await page.evaluate(async () => {
    const store = document
      .querySelector('#app[data-v-app], #app > [data-v-app]')
      .__vue_app__.config.globalProperties.$pinia._s.get('workspace');
    const rt = store.pluginRuntime.find((r) => r.id === 'mind-map');
    await store.interactWithPlugin({
      workspaceId: store.workspace.id,
      pluginId: 'mind-map',
      instanceId: rt.instanceId,
      kind: 'command',
      name: 'create',
      payload: { workspaceId: store.workspace.id },
    });
  });

  await expect
    .poll(() =>
      page.evaluate(() => {
        const store = document
          .querySelector('#app[data-v-app], #app > [data-v-app]')
          .__vue_app__.config.globalProperties.$pinia._s.get('workspace');
        return store.workspace.files.some((f) => f.path === '未命名导图.mindmap.md');
      }),
    )
    .toBe(true);

  const editorIframe = page
    .frameLocator('iframe[title="插件界面隔离容器"]')
    .last()
    .frameLocator('iframe[title="插件自定义界面"]');
  await expect(editorIframe.locator('[data-autp-id="editor-add-child"]')).toBeVisible({ timeout: 15000 });
  await expect(editorIframe.locator('svg.mm-svg')).toContainText('未命名导图', { timeout: 15000 });

  // Add a child node, fill text, press Enter, and verify persisted Markdown updates
  await editorIframe.locator('[data-autp-id="editor-add-child"]').click();
  const inlineInput = editorIframe.locator('[data-autp-id="mindmap-inline-input"]');
  await expect(inlineInput).toBeVisible({ timeout: 5000 });
  await inlineInput.fill('浏览器新增分支');
  await inlineInput.press('Enter');

  await expect(editorIframe.locator('svg.mm-svg')).toContainText('浏览器新增分支', { timeout: 5000 });

  // Wait for debounced save to persist into 未命名导图.mindmap.md (status returns to 已保存 & content persisted)
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const store = document
            .querySelector('#app[data-v-app], #app > [data-v-app]')
            .__vue_app__.config.globalProperties.$pinia._s.get('workspace');
          const rt = store.pluginRuntime.find((r) => r.id === 'mind-map');
          const editorState = rt?.views.find((v) => v.id === 'editor')?.custom?.state;
          return editorState && !editorState.dirty ? String(editorState.content ?? '') : '';
        }),
      { timeout: 10000 },
    )
    .toContain('浏览器新增分支');

  await page.screenshot({ path: resolve(artifactDir, '03-editor-light.png'), fullPage: true });

  // Verify Undo reverts the added node
  await editorIframe.locator('[data-autp-id="editor-undo"]').click();
  await expect(editorIframe.locator('svg.mm-svg')).not.toContainText('浏览器新增分支', { timeout: 5000 });
  // Redo brings it back
  await editorIframe.locator('[data-autp-id="editor-redo"]').click();
  await expect(editorIframe.locator('svg.mm-svg')).toContainText('浏览器新增分支', { timeout: 5000 });

  // 6. Verify dark theme adaptation
  await page.evaluate(() => {
    document.documentElement.dataset.theme = 'dark';
    window.dispatchEvent(new Event('tano-theme-changed'));
  });
  await page.waitForTimeout(350);
  await page.screenshot({ path: resolve(artifactDir, '04-editor-dark.png'), fullPage: true });
  await page.evaluate(() => {
    document.documentElement.dataset.theme = 'light';
    window.dispatchEvent(new Event('tano-theme-changed'));
  });
  await page.waitForTimeout(200);

  // 7. Verify 500-node mindmap opens and renders smoothly in the real browser
  const lines500 = ['---', 'layout: mindmap', 'theme: auto', '---', '', '- 500 节点浏览器压测'];
  let nCount = 1;
  for (let b = 0; b < 10 && nCount < 500; b++) {
    lines500.push(`  - 分支 ${b + 1}`);
    nCount++;
    for (let c = 0; c < 7 && nCount < 500; c++) {
      lines500.push(`    - 节点 ${b + 1}.${c + 1}`);
      nCount++;
      for (let d = 0; d < 6 && nCount < 500; d++) {
        lines500.push(`      - 细节 ${b + 1}.${c + 1}.${d + 1}`);
        nCount++;
      }
    }
  }
  const t500Start = Date.now();
  await page.evaluate(async (content) => {
    const store = document
      .querySelector('#app[data-v-app], #app > [data-v-app]')
      .__vue_app__.config.globalProperties.$pinia._s.get('workspace');
    await store.create('bench-500.mindmap.md', false, content);
    const file = store.workspace.files.find((f) => f.path === 'bench-500.mindmap.md');
    const rt = store.pluginRuntime.find((r) => r.id === 'mind-map');
    await store.interactWithPlugin({
      workspaceId: store.workspace.id,
      pluginId: 'mind-map',
      instanceId: rt.instanceId,
      kind: 'command',
      name: 'open-editor',
      payload: { workspaceId: store.workspace.id, fileId: file.id },
    });
  }, lines500.join('\n') + '\n');

  await expect(editorIframe.locator('g.mm-node')).toHaveCount(500, { timeout: 15000 });
  const t500Elapsed = Date.now() - t500Start;
  console.info(`[mind-map browser 500-node open+render] ${t500Elapsed}ms`);
  await page.screenshot({ path: resolve(artifactDir, '05-bench-500-nodes.png'), fullPage: true });

  // 8. Check AUTP custom provider registration AND real ui.query / ui.act on mind-map tab view
  const autpInfo = await page.evaluate(async (modUrl) => {
    const app = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__;
    const pinia = app.config.globalProperties.$pinia;
    const store = pinia._s.get('workspace');
    const rt = store.pluginRuntime.find((r) => r.id === 'mind-map');
    const blockView = rt?.views.find((v) => v.id === 'block');
    const editorView = rt?.views.find((v) => v.id === 'editor');
    const previewView = rt?.views.find((v) => v.id === 'preview');
    const runtimeMod = await import(modUrl);
    const host = runtimeMod.resolveWorkbenchUiTreeHost?.(pinia);
    const tabQuery = host ? await host.query({ labelContains: '500 节点浏览器压测' }) : { matches: [] };
    const rootNode = tabQuery.matches.find((m) => m.id.startsWith('tab:plugin:mind-map:editor:cpv:'));
    const selectRes =
      host && rootNode
        ? await host.act({ nodeId: rootNode.id, action: 'select_node' }, { access: 'read' })
        : null;
    const addRes =
      host && rootNode
        ? await host.act(
            { nodeId: rootNode.id, action: 'add_child', args: { text: 'AUTP标签页新增分支' } },
            { access: 'write', allowConfirmed: true },
          )
        : null;
    return {
      blockHasAutp: Boolean(blockView?.hasUiTreeProvider),
      editorHasAutp: Boolean(editorView?.hasUiTreeProvider),
      previewHasAutp: Boolean(previewView?.hasUiTreeProvider),
      rootId: rootNode?.id ?? '',
      rootUntrusted: rootNode?.untrustedSource ?? '',
      selectOk: Boolean(selectRes?.ok),
      addOk: Boolean(addRes?.ok),
    };
  }, runtimeUrl);
  expect(autpInfo.blockHasAutp).toBe(true);
  expect(autpInfo.editorHasAutp).toBe(true);
  expect(autpInfo.previewHasAutp).toBe(true);
  expect(autpInfo.rootId).toContain('tab:plugin:mind-map:editor:cpv:');
  expect(autpInfo.rootUntrusted).toBe('mind-map');
  expect(autpInfo.selectOk).toBe(true);
  expect(autpInfo.addOk).toBe(true);
  await expect(editorIframe.locator('svg.mm-svg')).toContainText('AUTP标签页新增分支', { timeout: 10000 });

  // 9. Unload degradation: disable mind-map -> code blocks fall back, .mindmap.md opens as readable Markdown list
  await page.evaluate(async () => {
    const store = document
      .querySelector('#app[data-v-app], #app > [data-v-app]')
      .__vue_app__.config.globalProperties.$pinia._s.get('workspace');
    await store.changePlugin({ id: 'mind-map', enabled: false }, store.workspace.id);
    const demoFile = store.workspace.files.find((f) => f.path === 'mindmap-demo.md');
    if (demoFile) await store.openFile(demoFile);
  });

  await expect(page.locator('.tano-plugin-code-block[data-language="markmap"]')).toHaveCount(0, { timeout: 15000 });
  await expect(page.locator('.tano-plugin-code-block[data-language="mindmap"]')).toHaveCount(0, { timeout: 15000 });
  const remainingMindMapAutp = await page.evaluate(async (modUrl) => {
    const app = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__;
    const pinia = app.config.globalProperties.$pinia;
    const runtimeMod = await import(modUrl);
    const host = runtimeMod.resolveWorkbenchUiTreeHost?.(pinia);
    const q = host ? await host.query({ kind: 'plugin:mindmap_node' }) : { matches: [] };
    return q.matches.length;
  }, runtimeUrl);
  expect(remainingMindMapAutp).toBe(0);

  // Open 未命名导图.mindmap.md as ordinary Markdown document after disabling plugin
  await page.evaluate(async () => {
    const store = document
      .querySelector('#app[data-v-app], #app > [data-v-app]')
      .__vue_app__.config.globalProperties.$pinia._s.get('workspace');
    const mapFile = store.workspace.files.find((f) => f.path === '未命名导图.mindmap.md');
    if (mapFile) await store.openFile(mapFile);
  });
  await expect(page.locator('.ProseMirror').first()).toContainText('核心想法', { timeout: 10000 });
  await expect(page.locator('.ProseMirror').first()).toContainText('浏览器新增分支', { timeout: 10000 });
  await page.screenshot({ path: resolve(artifactDir, '06-unload-degraded.png'), fullPage: true });

  expect(pageErrors).toEqual([]);
});
