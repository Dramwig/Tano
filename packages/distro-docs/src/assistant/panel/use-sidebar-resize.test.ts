// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { computed, createApp, defineComponent, h, nextTick, ref } from 'vue';
import {
  ASSISTANT_SIDEBAR_COLLAPSE_WIDTH,
  ASSISTANT_SIDEBAR_MAX_WIDTH,
  ASSISTANT_SIDEBAR_MIN_WIDTH,
  ASSISTANT_SIDEBAR_WIDTH_PREFERENCE_KEY,
  assistantSidebarWidthLimit,
  clampAssistantSidebarWidth,
  defaultAssistantSidebarWidth,
  useAssistantSidebarResize,
} from './use-sidebar-resize';

function pointerEvent(type: string, init: { clientX?: number; button?: number; pointerId?: number } = {}) {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: init.clientX ?? 0,
    button: init.button ?? 0,
  });
  Object.defineProperty(event, 'pointerId', { value: init.pointerId ?? 1 });
  return event as unknown as PointerEvent;
}

describe('assistant sidebar resize', () => {
  let cleanup: (() => void) | undefined;

  afterEach(() => {
    cleanup?.();
    cleanup = undefined;
    localStorage.clear();
    document.documentElement.classList.remove('assistant-sidebar-resizing');
  });

  it('computes default and clamped bounds from viewport and container width', () => {
    expect(defaultAssistantSidebarWidth(1000)).toBe(360);
    expect(defaultAssistantSidebarWidth(1400)).toBe(448);
    expect(defaultAssistantSidebarWidth(2000)).toBe(480);

    expect(assistantSidebarWidthLimit(1200)).toBe(ASSISTANT_SIDEBAR_MAX_WIDTH);
    expect(assistantSidebarWidthLimit(800)).toBe(480);
    expect(assistantSidebarWidthLimit(500)).toBe(ASSISTANT_SIDEBAR_MIN_WIDTH);

    expect(clampAssistantSidebarWidth(200, 1200)).toBe(ASSISTANT_SIDEBAR_MIN_WIDTH);
    expect(clampAssistantSidebarWidth(900, 1200)).toBe(ASSISTANT_SIDEBAR_MAX_WIDTH);
    expect(clampAssistantSidebarWidth(512.4, 1200)).toBe(512);
  });

  function mountHarness(options: { parentWidth?: number; panelWidth?: number; enabled?: boolean } = {}) {
    const parentWidth = options.parentWidth ?? 1200;
    const panelWidth = ref(options.panelWidth ?? 400);
    const enabled = ref(options.enabled ?? true);
    const opened = ref(true);
    let api!: ReturnType<typeof useAssistantSidebarResize>;

    const container = document.createElement('div');
    container.getBoundingClientRect = () => new DOMRect(0, 0, parentWidth, 800);
    document.body.append(container);

    const Harness = defineComponent({
      setup() {
        const panel = ref<HTMLElement>();
        api = useAssistantSidebarResize({
          window,
          document,
          panel,
          enabled: computed(() => enabled.value),
          opened: computed(() => opened.value),
          setOpened: (value) => { opened.value = value; },
        });
        return () =>
          h('aside', {
            ref: (el) => {
              const element = el as HTMLElement | null;
              if (element) {
                element.getBoundingClientRect = () => new DOMRect(parentWidth - panelWidth.value, 0, panelWidth.value, 800);
              }
              panel.value = element ?? undefined;
            },
            style: api.sidebarWidthStyle.value,
          }, [
            h('div', {
              class: 'handle',
              tabindex: 0,
              onPointerdown: api.startSidebarResize,
              onKeydown: api.resizeSidebarWithKeyboard,
              onDblclick: api.resetWidth,
            }),
          ]);
      },
    });

    const app = createApp(Harness);
    app.mount(container);
    cleanup = () => {
      app.unmount();
      container.remove();
    };
    return {
      container,
      handle: () => container.querySelector<HTMLElement>('.handle')!,
      panel: () => container.querySelector<HTMLElement>('aside')!,
      api,
      enabled,
      opened,
      panelWidth,
    };
  }

  it('widens when dragging left, narrows when dragging right, persists width, and restores saved width', async () => {
    const { handle, panel, api } = mountHarness({ parentWidth: 1200, panelWidth: 400 });
    handle().dispatchEvent(pointerEvent('pointerdown', { clientX: 800 }));
    await nextTick();
    expect(api.resizingSidebar.value).toBe(true);
    expect(document.documentElement.classList.contains('assistant-sidebar-resizing')).toBe(true);

    // Drag left by 120px -> width 520px
    window.dispatchEvent(pointerEvent('pointermove', { clientX: 680 }));
    await nextTick();
    expect(api.sidebarWidth.value).toBe(520);
    expect(panel().style.getPropertyValue('--assistant-sidebar-width')).toBe('520px');

    // Drag right by 180px from start -> width 220px, clamped to min 300px
    window.dispatchEvent(pointerEvent('pointermove', { clientX: 980 }));
    await nextTick();
    expect(api.sidebarWidth.value).toBe(ASSISTANT_SIDEBAR_MIN_WIDTH);

    // Drag left to 460px and release
    window.dispatchEvent(pointerEvent('pointermove', { clientX: 740 }));
    window.dispatchEvent(pointerEvent('pointerup', { clientX: 740 }));
    await nextTick();

    expect(api.resizingSidebar.value).toBe(false);
    expect(document.documentElement.classList.contains('assistant-sidebar-resizing')).toBe(false);
    expect(localStorage.getItem(ASSISTANT_SIDEBAR_WIDTH_PREFERENCE_KEY)).toBe('460');

    // Remounting restores saved width
    cleanup?.();
    const second = mountHarness({ parentWidth: 1200, panelWidth: 400 });
    await nextTick();
    expect(second.api.sidebarWidth.value).toBe(460);
    expect(second.panel().style.getPropertyValue('--assistant-sidebar-width')).toBe('460px');
  });

  it('snaps closed when dragged far right, reopens if dragged back left, and preserves pre-collapse width', async () => {
    const { handle, api, opened } = mountHarness({ parentWidth: 1200, panelWidth: 420 });
    handle().dispatchEvent(pointerEvent('pointerdown', { clientX: 780 }));

    // Drag far right so raw width <= collapse threshold
    const collapseX = 780 + (420 - ASSISTANT_SIDEBAR_COLLAPSE_WIDTH);
    window.dispatchEvent(pointerEvent('pointermove', { clientX: collapseX }));
    await nextTick();
    expect(opened.value).toBe(false);

    // Drag back left past min width reopens
    window.dispatchEvent(pointerEvent('pointermove', { clientX: 780 + 80 }));
    await nextTick();
    expect(opened.value).toBe(true);
    expect(api.sidebarWidth.value).toBe(340);

    // Drag far right again and release -> stays closed and saves pre-collapse width (420)
    window.dispatchEvent(pointerEvent('pointermove', { clientX: collapseX }));
    window.dispatchEvent(pointerEvent('pointerup', { clientX: collapseX }));
    await nextTick();
    expect(opened.value).toBe(false);
    expect(localStorage.getItem(ASSISTANT_SIDEBAR_WIDTH_PREFERENCE_KEY)).toBe('420');

    // Reopening restores pre-collapse width
    opened.value = true;
    await nextTick();
    expect(api.sidebarWidth.value).toBe(420);
  });

  it('supports keyboard resizing and double-click / Enter reset', async () => {
    const { handle, api } = mountHarness({ parentWidth: 1200, panelWidth: 400 });

    handle().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
    await nextTick();
    expect(api.sidebarWidth.value).toBe(410);
    expect(localStorage.getItem(ASSISTANT_SIDEBAR_WIDTH_PREFERENCE_KEY)).toBe('410');

    handle().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
    await nextTick();
    expect(api.sidebarWidth.value).toBe(400);

    handle().dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }));
    await nextTick();
    expect(api.sidebarWidth.value).toBe(ASSISTANT_SIDEBAR_MIN_WIDTH);

    handle().dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
    await nextTick();
    expect(api.sidebarWidth.value).toBe(ASSISTANT_SIDEBAR_MAX_WIDTH);

    handle().dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    await nextTick();
    expect(api.sidebarWidth.value).toBeNull();
    expect(localStorage.getItem(ASSISTANT_SIDEBAR_WIDTH_PREFERENCE_KEY)).toBeNull();
  });
});
