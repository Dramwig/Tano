// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { createApp, h, nextTick, ref, type App } from 'vue';
import ImagePreview from './ImagePreview.vue';

let app: App | undefined;

afterEach(() => {
  app?.unmount();
  app = undefined;
  document.body.replaceChildren();
});

function mountPreview(initial: { src?: string; alt?: string; path?: string; loading?: boolean } = {}) {
  const src = ref(initial.src ?? 'blob:test-image');
  const loading = ref(initial.loading ?? false);
  const root = document.createElement('div');
  document.body.append(root);
  app = createApp(() => h(ImagePreview, {
    src: src.value,
    alt: initial.alt ?? 'test-image.png',
    path: initial.path ?? 'assets/test-image.png',
    loading: loading.value,
  }));
  app.mount(root);
  return { root, src, loading };
}

describe('ImagePreview', () => {
  it('zooms on direct wheel scrolling and Ctrl+wheel', async () => {
    const { root } = mountPreview();
    const viewport = root.querySelector('.image-preview') as HTMLElement;
    const img = root.querySelector('img') as HTMLImageElement;
    const valueBtn = root.querySelector('.image-preview-zoom-value') as HTMLButtonElement;

    expect(img.getAttribute('draggable')).toBe('false');
    expect(valueBtn.textContent?.trim()).toBe('100%');

    const directZoomIn = new WheelEvent('wheel', { deltaY: -120, cancelable: true });
    viewport.dispatchEvent(directZoomIn);
    await nextTick();
    expect(directZoomIn.defaultPrevented).toBe(true);
    const afterDirect = Number.parseInt(valueBtn.textContent ?? '0', 10);
    expect(afterDirect).toBeGreaterThan(100);

    const ctrlZoomIn = new WheelEvent('wheel', { deltaY: -120, ctrlKey: true, cancelable: true });
    viewport.dispatchEvent(ctrlZoomIn);
    await nextTick();
    expect(ctrlZoomIn.defaultPrevented).toBe(true);
    expect(Number.parseInt(valueBtn.textContent ?? '0', 10)).toBeGreaterThan(afterDirect);

    const directZoomOut = new WheelEvent('wheel', { deltaY: 600, cancelable: true });
    viewport.dispatchEvent(directZoomOut);
    await nextTick();
    expect(Number.parseInt(valueBtn.textContent ?? '0', 10)).toBeLessThan(100);
  });

  it('supports pointer drag panning and resets on button, double-click, keyboard, or src change', async () => {
    const { root, src } = mountPreview();
    const viewport = root.querySelector('.image-preview') as HTMLElement;
    const img = root.querySelector('img') as HTMLImageElement;
    const zoomValue = root.querySelector('.image-preview-zoom-value') as HTMLButtonElement;

    viewport.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, button: 0, clientX: 100, clientY: 100, cancelable: true }));
    viewport.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX: 145, clientY: 130 }));
    viewport.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, clientX: 145, clientY: 130 }));
    await nextTick();
    expect(img.style.transform).toBe('translate(45px, 30px) scale(1)');

    // Clicking reset recenters and restores 100%.
    zoomValue.click();
    await nextTick();
    expect(img.style.transform).toBe('translate(0px, 0px) scale(1)');

    // Double-click zooms in to 200%, second double-click resets to 100%.
    viewport.dispatchEvent(new MouseEvent('dblclick', { clientX: 0, clientY: 0 }));
    await nextTick();
    expect(zoomValue.textContent?.trim()).toBe('200%');
    viewport.dispatchEvent(new MouseEvent('dblclick', { clientX: 0, clientY: 0 }));
    await nextTick();
    expect(zoomValue.textContent?.trim()).toBe('100%');

    // Keyboard shortcuts zoom in/out and reset.
    viewport.dispatchEvent(new KeyboardEvent('keydown', { key: '+', cancelable: true }));
    await nextTick();
    expect(zoomValue.textContent?.trim()).toBe('125%');
    viewport.dispatchEvent(new KeyboardEvent('keydown', { key: '0', cancelable: true }));
    await nextTick();
    expect(zoomValue.textContent?.trim()).toBe('100%');

    // Changing src resets zoom and offset.
    viewport.dispatchEvent(new KeyboardEvent('keydown', { key: '+', cancelable: true }));
    await nextTick();
    expect(zoomValue.textContent?.trim()).toBe('125%');
    src.value = 'blob:next-image';
    await nextTick();
    expect(zoomValue.textContent?.trim()).toBe('100%');
    expect((root.querySelector('img') as HTMLImageElement).style.transform).toBe('translate(0px, 0px) scale(1)');
  });
});
