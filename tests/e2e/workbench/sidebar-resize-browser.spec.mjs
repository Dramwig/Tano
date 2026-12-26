import { test, expect } from '@playwright/test';

const origin = 'http://127.0.0.1:43845/?distro=factory';
test.use({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });

async function open(page) {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await page.addInitScript(() => {
    if (window.top !== window) return;
    if (!localStorage.getItem('tano.preference.sidebarWidth'))
      localStorage.setItem('tano.preference.sidebarWidth', '300');
  });
  await page.goto(origin);
  await expect(page).toHaveTitle(/Tano.*Markdown/);
  await expect(page.getByRole('textbox', { name: 'Markdown 文档编辑器', exact: true })).toBeVisible();
  await expect(page.locator('vite-error-overlay')).toHaveCount(0);
  await expect(page.locator('.sidebar')).toBeVisible();
  return errors;
}

async function startDrag(page) {
  const bounds = await page.getByRole('separator', { name: '调整侧栏宽度' }).boundingBox();
  const point = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
  await page.mouse.move(point.x, point.y);
  await page.mouse.down();
  await expect(page.locator('.app-shell')).toHaveClass(/sidebar-resizing/);
  return width => page.mouse.move(point.x + width - 300, point.y, { steps: 8 });
}

async function expectWidth(page, width) {
  await expect.poll(async () => (await page.locator('.sidebar').boundingBox())?.width).toBe(width);
}

test('the resize edge stays above the editor toolbar and can be dragged there', async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    if (window.top === window) localStorage.setItem('tano.preference.toolbarMode', 'fixed');
  });
  const errors = await open(page);
  const handle = page.getByRole('separator', { name: '调整侧栏宽度' });
  const bounds = await handle.boundingBox();
  const toolbar = await page.locator('.editor-toolbar').first().boundingBox();
  const point = { x: bounds.x + bounds.width / 2 + 0.5, y: toolbar.y + toolbar.height / 2 };
  await page.mouse.move(point.x, point.y);
  expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.classList.contains('sidebar-resize-handle'), point)).toBe(true);
  expect(await handle.evaluate(element => getComputedStyle(element, '::after').backgroundColor)).not.toBe('rgba(0, 0, 0, 0)');
  await page.screenshot({ path: testInfo.outputPath('sidebar-edge-hover.png') });
  await page.mouse.down();
  await expect(page.locator('.app-shell')).toHaveClass(/sidebar-resizing/);
  await page.mouse.move(point.x + 50, point.y, { steps: 8 });
  await page.mouse.up();
  await expectWidth(page, 350);
  expect(errors).toEqual([]);
});

test('coalesces a burst into one live width and commits a release before the next frame', async ({ page }) => {
  const errors = await open(page);
  await startDrag(page);
  const shell = page.locator('.app-shell');
  const preview = await shell.evaluate(async shell => {
    const drawer = shell.querySelector('.sidebar');
    const handle = drawer.querySelector('.sidebar-resize-handle');
    let writes = 0;
    const observer = new MutationObserver(records => { writes += records.length; });
    observer.observe(drawer, { attributes: true, attributeFilter: ['style'] });
    for (let i = 1; i <= 1000; i++) {
      shell.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX: 301 + (i - 1) % 100 }));
    }
    await new Promise(requestAnimationFrame);
    observer.disconnect();
    return {
      writes,
      width: drawer.getBoundingClientRect().width,
      contentLeft: shell.querySelector('.main-column').getBoundingClientRect().left,
      aria: handle.getAttribute('aria-valuenow'),
      root: document.documentElement.style.getPropertyValue('--sidebar-width'),
      saved: localStorage.getItem('tano.preference.sidebarWidth'),
    };
  });
  expect(preview).toEqual({ writes: 1, width: 400, contentLeft: 400, aria: '400', root: '300px', saved: '300' });
  await shell.evaluate(shell => {
    for (const type of ['pointermove', 'pointerup']) {
      shell.dispatchEvent(new PointerEvent(type, { pointerId: 1, clientX: 365 }));
    }
  });
  await page.mouse.up();
  await expect(shell).not.toHaveClass(/sidebar-resizing/);
  await expectWidth(page, 365);
  await expect(page.locator('.sidebar-resize-handle')).toHaveAttribute('aria-valuenow', '365');
  expect(await page.evaluate(() => localStorage.getItem('tano.preference.sidebarWidth'))).toBe('365');
  await expect.poll(() => page.locator('.document-layout > .tano-scrollbars').evaluate(layer =>
    layer.style.display !== 'none' && layer.clientWidth === layer.parentElement.clientWidth,
  )).toBe(true);
  expect(errors).toEqual([]);
});

test('dragging beyond the minimum snaps closed and the opener restores the starting width', async ({ page }) => {
  const errors = await open(page);
  const dragTo = await startDrag(page);
  await dragTo(240);
  await expectWidth(page, 240);
  await dragTo(160);
  await expectWidth(page, 180);
  await expect(page.locator('.app-shell')).not.toHaveClass(/sidebar-hidden/);
  await dragTo(140);
  await expectWidth(page, 180);
  await expect(page.locator('.app-shell')).not.toHaveClass(/sidebar-hidden/);
  await dragTo(101);
  await expectWidth(page, 180);
  await expect(page.locator('.app-shell')).not.toHaveClass(/sidebar-hidden/);
  await dragTo(100);
  await expect(page.locator('.sidebar')).toBeHidden();
  await expect.poll(async () => (await page.locator('.main-column').boundingBox()).x).toBe(0);
  await page.mouse.up();
  await expect(page.locator('.app-shell')).not.toHaveClass(/sidebar-resizing/);
  expect(await page.evaluate(() => localStorage.getItem('tano.preference.sidebarWidth'))).toBe('300');
  await page.getByRole('button', { name: '展开侧栏', exact: true }).click();
  await expectWidth(page, 300);
  await page.mouse.move(400, 400);
  await expectWidth(page, 300);
  expect(errors).toEqual([]);
});

test('dragging the plan sidebar closed slides it out in sync with the document, even after release', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const errors = await open(page);
  await page.getByRole('tab', { name: '计划', exact: true }).click();
  const dragTo = await startDrag(page);
  await dragTo(140);
  await expectWidth(page, 180);
  const frames = await page.locator('.app-shell').evaluate(async shell => {
    const drawer = shell.querySelector('.sidebar');
    const content = shell.querySelector('.main-column');
    const frame = () => new Promise(requestAnimationFrame);
    shell.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX: 90 }));
    await frame();
    shell.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, clientX: 90 }));
    const samples = [];
    const start = performance.now();
    while (performance.now() - start < 1000) {
      await frame();
      const { width, right } = drawer.getBoundingClientRect();
      if (!width) break;
      if (right > 0 && right < 180) samples.push({ width, right, left: content.getBoundingClientRect().left });
    }
    return samples;
  });
  await page.mouse.up();
  expect(frames.length).toBeGreaterThan(1);
  expect(frames[0].right).toBeGreaterThan(frames.at(-1).right);
  expect(frames.every(frame => frame.width === 180 && frame.right === frame.left)).toBe(true);
  await expect(page.locator('.sidebar')).toBeHidden();
  expect((await page.locator('.main-column').boundingBox()).x).toBe(0);
  expect(errors).toEqual([]);
});

for (const trigger of ['drag', 'button']) {
  test(`the sidebar slides open with the document after a snap via ${trigger}`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    const errors = await open(page);
    const dragTo = await startDrag(page);
    await dragTo(90);
    await expect(page.locator('.sidebar')).toBeHidden();
    if (trigger === 'button') await page.mouse.up();
    const target = trigger === 'drag' ? 240 : 300;
    const frames = await page.locator('.app-shell').evaluate(async (shell, { trigger, target }) => {
      const drawer = shell.querySelector('.sidebar');
      const content = shell.querySelector('.main-column');
      if (trigger === 'drag') {
        shell.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX: target }));
      } else {
        shell.querySelector('button[aria-label="展开侧栏"]').click();
      }
      const samples = [];
      const start = performance.now();
      while (performance.now() - start < 1000) {
        await new Promise(requestAnimationFrame);
        const { width, right } = drawer.getBoundingClientRect();
        if (right >= target) break;
        if (right > 0) samples.push({ width, right, left: content.getBoundingClientRect().left });
      }
      return samples;
    }, { trigger, target });
    if (trigger === 'drag') await page.mouse.up();
    expect(frames.length).toBeGreaterThan(1);
    expect(frames[0].right).toBeLessThan(frames.at(-1).right);
    expect(frames.every(frame => frame.width === target && frame.right === frame.left)).toBe(true);
    await expectWidth(page, target);
    expect((await page.locator('.main-column').boundingBox()).x).toBe(target);
    expect(errors).toEqual([]);
  });
}

test('a captured drag can reverse out of the snap without flickering at the threshold', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const errors = await open(page);
  const dragTo = await startDrag(page);
  await dragTo(90);
  await expect(page.locator('.app-shell')).toHaveClass(/sidebar-hidden/);
  await dragTo(160);
  await expect(page.locator('.app-shell')).toHaveClass(/sidebar-hidden/);
  await dragTo(200);
  await expectWidth(page, 200);
  await expect.poll(() => page.evaluate(() => [
    document.querySelector('.sidebar').getBoundingClientRect().right,
    document.querySelector('.main-column').getBoundingClientRect().left,
  ])).toEqual([200, 200]);
  await dragTo(350);
  await expectWidth(page, 350);
  await page.mouse.up();
  await expect(page.locator('.app-shell')).not.toHaveClass(/sidebar-resizing/);
  expect(await page.evaluate(() => localStorage.getItem('tano.preference.sidebarWidth'))).toBe('350');
  await page.reload();
  await expectWidth(page, 350);
  expect(errors).toEqual([]);
});

test('keyboard minimum and maximum sizing and pointer cancellation leave resizing usable', async ({ page }) => {
  const errors = await open(page);
  const handle = page.getByRole('separator', { name: '调整侧栏宽度' });
  await handle.focus();
  await page.keyboard.press('Home');
  await expectWidth(page, 180);
  await page.keyboard.press('ArrowLeft');
  await expectWidth(page, 180);
  await page.keyboard.press('End');
  await expectWidth(page, 480);
  await page.keyboard.press('ArrowRight');
  await expectWidth(page, 480);
  await page.keyboard.press('ArrowLeft');
  await expectWidth(page, 470);
  const bounds = await handle.boundingBox();
  await page.mouse.move(bounds.x + bounds.width / 2, 400);
  await page.mouse.down();
  await page.mouse.move(350, 400);
  await page.locator('.app-shell').dispatchEvent('pointercancel', { pointerId: 1 });
  await expect(page.locator('.app-shell')).not.toHaveClass(/sidebar-resizing/);
  const width = (await page.locator('.sidebar').boundingBox()).width;
  await page.mouse.move(100, 400);
  await page.mouse.up();
  await expectWidth(page, width);
  expect(errors).toEqual([]);
});
