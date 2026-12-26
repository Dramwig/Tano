import { test, expect } from '@playwright/test';

const origin = 'http://127.0.0.1:43845';

async function ensureWorkspace(page) {
  await page.addInitScript(() => {
    if (window.top === window) localStorage.setItem('tano.preference.locale', 'zh-CN');
  });
  await page.goto(origin);
  const setupDialog = page.locator('.composition-backdrop');
  const workspaceReady = () =>
    document.querySelector('#app[data-v-app], #app > [data-v-app]')?.__vue_app__?.config.globalProperties.$pinia?._s.get('workspace')?.workspace;
  const landed = await Promise.race([
    setupDialog.waitFor({ state: 'visible', timeout: 20000 }).then(() => 'setup'),
    page.waitForFunction(workspaceReady, { timeout: 20000 }).then(() => 'workspace'),
  ]);
  if (landed === 'setup') {
    await setupDialog.locator('.cards button').first().click();
    await page.getByRole('button', { name: '预览并应用', exact: true }).click();
    await page.getByRole('button', { name: '确认应用', exact: true }).click();
    await expect.poll(async () => {
      const approve = page.getByRole('button', { name: '批准', exact: true });
      if (await approve.isVisible().catch(() => false)) await approve.click();
      return setupDialog.count();
    }, { timeout: 20000, intervals: [100, 200] }).toBe(0);
    await page.waitForFunction(workspaceReady);
  }
}

async function createDoc(page, name, content) {
  await page.evaluate(
    async ({ name, content }) => {
      const store = document.querySelector('#app[data-v-app], #app > [data-v-app]').__vue_app__.config.globalProperties.$pinia._s.get('workspace');
      await store.create(name, false, content);
    },
    { name, content },
  );
}

test('outline scrollbar sits flush at the card right edge and stays hidden during expand animation', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await ensureWorkspace(page);

  // 1) Medium document: fits inside the expanded card without needing a scrollbar.
  const mediumDoc = Array.from({ length: 8 }, (_, i) => `## Medium Section ${i + 1}: Heading title wrapping across lines\n\nBody paragraph ${i + 1}.\n`).join('\n');
  await createDoc(page, 'outline-medium.md', mediumDoc);

  const aside = page.locator('aside.inspector.inspector-outline.inspector-hover-outline');
  const surface = aside.locator('.inspector-surface');
  const outline = aside.locator('nav.outline');
  await expect(aside).toBeVisible();
  await page.mouse.move(10, 10);
  await expect.poll(() => surface.evaluate(el => el.getBoundingClientRect().width)).toBeLessThan(40);

  const railBox = await surface.boundingBox();
  expect(railBox).not.toBeNull();

  const mediumSampler = aside.evaluate(async root => {
    const surface = root.querySelector('.inspector-surface');
    const nav = root.querySelector('nav.outline');
    const frames = [];
    const start = performance.now();
    while (performance.now() - start < 550) {
      await new Promise(requestAnimationFrame);
      const layer = nav.querySelector(':scope > .tano-scrollbars');
      const track = layer?.querySelector('.tano-scrollbar[data-axis="y"]');
      const layerStyle = layer ? getComputedStyle(layer) : null;
      const trackVisible = !!track && getComputedStyle(track).display !== 'none';
      const scrollbarShown =
        !!layer &&
        trackVisible &&
        layerStyle.visibility !== 'hidden' &&
        parseFloat(layerStyle.opacity) > 0.01;
      frames.push({
        width: surface.getBoundingClientRect().width,
        animating: root.hasAttribute('data-outline-animating'),
        overflow: nav.scrollHeight - nav.clientHeight,
        scrollbarShown,
      });
    }
    return frames;
  });

  await page.mouse.move(railBox.x + railBox.width / 2, railBox.y + railBox.height / 2);
  const mediumFrames = await mediumSampler;

  expect(mediumFrames.some(f => f.width > 40 && f.width < 220)).toBe(true);
  expect(mediumFrames.at(-1).width).toBeGreaterThan(200);
  expect(mediumFrames.every(f => !f.scrollbarShown)).toBe(true);
  // While animating to full size, .outline keeps its expanded height and never overflows.
  const animatingFrames = mediumFrames.filter(f => f.animating);
  expect(animatingFrames.length).toBeGreaterThan(0);
  expect(animatingFrames.every(f => f.overflow <= 1)).toBe(true);

  // 2) Long document: overflows the expanded card so a scrollbar should appear ONLY after expand finishes,
  //    and it must sit flush against the card's visual right edge.
  await page.mouse.move(10, 10);
  const longDoc = Array.from({ length: 45 }, (_, i) => `## Long Section ${i + 1}: Detailed heading entry\n\nParagraph ${i + 1}.\n`).join('\n');
  await createDoc(page, 'outline-long.md', longDoc);
  await expect(aside).toBeVisible();
  await expect.poll(() => surface.evaluate(el => el.getBoundingClientRect().width)).toBeLessThan(40);

  const longRailBox = await surface.boundingBox();
  expect(longRailBox).not.toBeNull();

  const longSampler = aside.evaluate(async root => {
    const surface = root.querySelector('.inspector-surface');
    const nav = root.querySelector('nav.outline');
    const frames = [];
    const start = performance.now();
    while (performance.now() - start < 700) {
      await new Promise(requestAnimationFrame);
      const layer = nav.querySelector(':scope > .tano-scrollbars');
      const track = layer?.querySelector('.tano-scrollbar[data-axis="y"]');
      const layerStyle = layer ? getComputedStyle(layer) : null;
      const trackVisible = !!track && getComputedStyle(track).display !== 'none';
      const scrollbarVisible =
        !!layer &&
        trackVisible &&
        layerStyle.visibility !== 'hidden' &&
        parseFloat(layerStyle.opacity) > 0.01;
      frames.push({
        width: surface.getBoundingClientRect().width,
        animating: root.hasAttribute('data-outline-animating'),
        scrollbarVisible,
      });
    }
    return frames;
  });

  // Hover into the middle of the rail so the pointer remains over nav.outline after expansion.
  await page.mouse.move(longRailBox.x + longRailBox.width / 2, longRailBox.y + Math.min(longRailBox.height - 20, 180));
  const longFrames = await longSampler;

  const midExpand = longFrames.filter(f => f.animating || (f.width > 40 && f.width < 220));
  expect(midExpand.length).toBeGreaterThan(0);
  expect(midExpand.every(f => !f.scrollbarVisible)).toBe(true);

  // Move pointer inside nav.outline after expansion to guarantee hover visibility, then check geometry.
  const navBox = await outline.boundingBox();
  expect(navBox).not.toBeNull();
  await page.mouse.move(navBox.x + navBox.width / 2, navBox.y + navBox.height / 2);

  await expect.poll(() =>
    outline.evaluate(nav => {
      const layer = nav.querySelector(':scope > .tano-scrollbars');
      if (!layer) return 0;
      const style = getComputedStyle(layer);
      return style.visibility === 'hidden' ? 0 : parseFloat(style.opacity);
    }),
  ).toBeGreaterThan(0.95);

  const geometry = await surface.evaluate(card => {
    const nav = card.querySelector('nav.outline');
    const track = nav.querySelector(':scope > .tano-scrollbars .tano-scrollbar[data-axis="y"]');
    const thumb = track.querySelector('.tano-scrollbar-thumb');
    const cardRect = card.getBoundingClientRect();
    const cardStyle = getComputedStyle(card);
    const innerRight = cardRect.right - parseFloat(cardStyle.borderRightWidth);
    const navRect = nav.getBoundingClientRect();
    const trackRect = track.getBoundingClientRect();
    const thumbRect = thumb.getBoundingClientRect();
    const edgeToken = parseFloat(getComputedStyle(thumb).getPropertyValue('--scrollbar-edge')) || 2;
    return {
      navRightGap: Math.abs(innerRight - navRect.right),
      trackRightGap: Math.abs(innerRight - trackRect.right),
      thumbRightGap: Math.abs(innerRight - thumbRect.right),
      edgeToken,
    };
  });

  // Scroll container & track sit flush against the card's inner right border (0px gap),
  // and the thumb sits at exactly --scrollbar-edge (2px), not inset by the 10px card padding.
  expect(geometry.navRightGap).toBeLessThanOrEqual(0.5);
  expect(geometry.trackRightGap).toBeLessThanOrEqual(0.5);
  expect(Math.abs(geometry.thumbRightGap - geometry.edgeToken)).toBeLessThanOrEqual(1);

  // Moving pointer away collapses the card; scrollbar hides immediately and stays hidden on the rail.
  await page.mouse.move(10, 10);
  await expect.poll(() => surface.evaluate(el => el.getBoundingClientRect().width)).toBeLessThan(40);
  const collapsedScrollbarVisible = await outline.evaluate(nav => {
    const layer = nav.querySelector(':scope > .tano-scrollbars');
    if (!layer) return false;
    const style = getComputedStyle(layer);
    return style.visibility !== 'hidden' && parseFloat(style.opacity) > 0.01;
  });
  expect(collapsedScrollbarVisible).toBe(false);
});
