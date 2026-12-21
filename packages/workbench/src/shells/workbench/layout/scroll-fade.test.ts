// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref, withDirectives } from 'vue';
import { vScrollFade } from './scroll-fade';

class FakeResizeObserver {
  static instances: FakeResizeObserver[] = [];
  observed = new Set<Element>();
  constructor(private readonly callback: ResizeObserverCallback) {
    FakeResizeObserver.instances.push(this);
  }
  observe(target: Element) {
    this.observed.add(target);
  }
  unobserve(target: Element) {
    this.observed.delete(target);
  }
  disconnect() {
    this.observed.clear();
  }
  trigger() {
    this.callback([], this as unknown as ResizeObserver);
  }
}

const originalResizeObserver = window.ResizeObserver;
const originalRaf = window.requestAnimationFrame;
const originalCancelRaf = window.cancelAnimationFrame;

afterEach(() => {
  FakeResizeObserver.instances = [];
  window.ResizeObserver = originalResizeObserver;
  window.requestAnimationFrame = originalRaf;
  window.cancelAnimationFrame = originalCancelRaf;
  vi.restoreAllMocks();
});

function installFrameQueue() {
  const callbacks = new Map<number, FrameRequestCallback>();
  let nextId = 1;
  window.ResizeObserver = FakeResizeObserver as unknown as typeof ResizeObserver;
  window.requestAnimationFrame = (cb) => {
    const id = nextId++;
    callbacks.set(id, cb);
    return id;
  };
  window.cancelAnimationFrame = (id) => {
    callbacks.delete(id);
  };
  return () => {
    const batch = [...callbacks.values()];
    callbacks.clear();
    for (const cb of batch) cb(0);
  };
}

describe('vScrollFade', () => {
  it('sets data-scroll-fade and updates edge fade variables on scroll', () => {
    const flush = installFrameQueue();
    const host = document.createElement('div');
    document.body.append(host);
    const app = createApp({
      render: () => withDirectives(h('div', { class: 'list' }, [h('div', 'item')]), [[vScrollFade]]),
    });
    app.mount(host);
    const list = host.querySelector<HTMLElement>('.list')!;
    let scrollTop = 0;
    Object.defineProperty(list, 'clientHeight', { configurable: true, value: 100 });
    Object.defineProperty(list, 'scrollHeight', { configurable: true, value: 300 });
    Object.defineProperty(list, 'scrollTop', {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => { scrollTop = value; },
    });

    flush();
    expect(list.hasAttribute('data-scroll-fade')).toBe(true);
    expect(list.style.getPropertyValue('--scroll-fade-top')).toBe('0px');
    expect(list.style.getPropertyValue('--scroll-fade-bottom')).toBe('18px');

    scrollTop = 10;
    list.dispatchEvent(new Event('scroll'));
    flush();
    expect(list.style.getPropertyValue('--scroll-fade-top')).toBe('10px');
    expect(list.style.getPropertyValue('--scroll-fade-bottom')).toBe('18px');

    scrollTop = 200;
    list.dispatchEvent(new Event('scroll'));
    flush();
    expect(list.style.getPropertyValue('--scroll-fade-top')).toBe('18px');
    expect(list.style.getPropertyValue('--scroll-fade-bottom')).toBe('0px');

    app.unmount();
    host.remove();
  });

  it('observes children inside display: contents wrappers', () => {
    installFrameQueue();
    const host = document.createElement('div');
    document.body.append(host);
    const app = createApp({
      render: () =>
        withDirectives(
          h('div', { class: 'scroll' }, [
            h('div', { style: { display: 'contents' } }, [
              h('section', { class: 'inner-section' }, 'agenda'),
            ]),
          ]),
          [[vScrollFade]],
        ),
    });
    app.mount(host);
    const section = host.querySelector('.inner-section')!;
    expect(FakeResizeObserver.instances[0]?.observed.has(section)).toBe(true);
    app.unmount();
    host.remove();
  });

  it('toggles cleanly when bound to a reactive boolean', async () => {
    const flush = installFrameQueue();
    const enabled = ref(false);
    const host = document.createElement('div');
    document.body.append(host);
    const app = createApp({
      render: () => withDirectives(h('div', { class: 'surface' }), [[vScrollFade, enabled.value]]),
    });
    app.mount(host);
    const surface = host.querySelector<HTMLElement>('.surface')!;
    expect(surface.hasAttribute('data-scroll-fade')).toBe(false);

    enabled.value = true;
    await nextTick();
    flush();
    expect(surface.hasAttribute('data-scroll-fade')).toBe(true);

    enabled.value = false;
    await nextTick();
    expect(surface.hasAttribute('data-scroll-fade')).toBe(false);
    expect(surface.style.getPropertyValue('--scroll-fade-bottom')).toBe('');

    app.unmount();
    host.remove();
  });
});
